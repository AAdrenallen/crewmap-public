import {
  CircleAdmin,
  DEFAULT_TRANSPORT_CONFIG,
  generateIdentity,
  publicIdentity,
  replay,
  type CircleOp,
  type DeliveryReport,
} from '@crewmap/p2p';
import { highwayDrive, T0 } from '../fixtures';
import { mulberry32 } from '../synth';
import { SimClock } from './clock';
import { PUBLIC_RELAY, SimDirectNet, SimRelayNet } from './network';
import { SimPhone, SimWakeNet } from './phone';
import { dataReport, PING_BYTES, type DataReport } from './scenarios';

export interface GroupOptions {
  /** D135 group relay hub on (the "after" case) or off (before). */
  hub: boolean;
  /** Crewmates together in one car (all driving, 5 s fixes) or one place (still, 5 min fixes). */
  where?: 'car' | 'place';
  /** Phones together, plus `outside` crewmates elsewhere. */
  together?: number;
  outside?: number;
  durationMin?: number;
  /** Kill the elected hub this many minutes in: 'offline' (battery died, walked off: links drop) or 'frozen' (app hung: links look up, nothing gets through). */
  kill?: { atMin: number; mode: 'offline' | 'frozen' };
  /** Which together phones are on Wi-Fi (true = all): their relay and direct bytes are not mobile data. */
  wifi?: boolean | boolean[];
  /** Together phone on a charger (index), default 1. */
  charging?: number;
  /** Together phones (from the last index down) on a build without the groupHub bit. */
  oldBuilds?: number;
  seed?: number;
}

export interface GroupResult {
  hub: boolean;
  where: 'car' | 'place';
  together: number;
  durationMin: number;
  /** Relay payload per together-phone (MODELLED, no TLS/TCP framing). */
  relay: DataReport;
  label: string;
  /** Direct-link KB per together-phone-hour (in + out, with data-channel framing). Mobile data unless on Wi-Fi. */
  directKBPerH: number;
  /** Mobile data per together-phone (relay + keep-alives + direct, phones on Wi-Fi count 0), KB/h. */
  mobileKBPerH: number;
  /** Mobile data of the worst-off together phone, KB/h. */
  mobileMaxKBPerH: number;
  /** Relay sockets held per together-phone (time average). */
  socketsAvg: number;
  /** Together phones that ended as hub / member. */
  roles: { hub: number; member: number; off: number };
  /** Hub kill: seconds until every member stopped following it (null = no kill / never fell back). */
  fallbackS: number | null;
  /** Acked messages from outside crewmates to together phones: delivered within 30 s. */
  inbound: { sent: number; ok: number };
  /** Presence from outside crewmates seen by together phones (fraction of fixes). */
  outsideFixesSeen: number;
}

/**
 * D135 group scenario (MODELLED, not measured): `together` crewmates in one car or one place with direct links between
 * them, plus crewmates elsewhere. Compares per-phone relay data, direct-link data and sockets with the group hub off
 * and on, and kills the hub mid-run to time the members' fallback to their own relays.
 */
export async function runGroupScenario(o: GroupOptions & { label?: string }): Promise<GroupResult> {
  const where = o.where ?? 'car';
  const together = o.together ?? 4;
  const outside = o.outside ?? 2;
  const n = together + outside;
  const durationMin = o.durationMin ?? 60;
  const clock = new SimClock(T0);
  const seed = o.seed ?? 7;
  const relays = new SimRelayNet(clock, 4321 + seed);
  const publicRelays = ['wss://r1.sim', 'wss://r2.sim', 'wss://r3.sim'];
  for (const r of publicRelays) relays.addRelay(r, PUBLIC_RELAY);
  // Outside phones never get a direct link (other networks, CGNAT): only the together pairs connect.
  const direct = new SimDirectNet(clock, relays.online, 0, 77 + seed);
  const wakeNet = new SimWakeNet(clock, true, 11 + seed);
  const ids = Array.from({ length: n }, () => generateIdentity());
  const admin = new CircleAdmin(ids[0]!);
  let log: CircleOp[] = admin.create('Sim', 'P0', T0);
  for (let i = 1; i < n; i++) log = [...log, ...admin.add(replay(log, ids[0]!), publicIdentity(ids[i]!), `P${i}`, T0)];
  const oldFrom = together - (o.oldBuilds ?? 0);
  const phones = ids.map(
    (id, i) =>
      new SimPhone(`P${i}`, id, log, clock, relays, direct, wakeNet, {
        config: { ...DEFAULT_TRANSPORT_CONFIG },
        publicRelays,
        pcRelays: [],
        groupHub: o.hub,
        oldBuild: i < together && i >= oldFrom,
      }),
  );
  const group = phones.slice(0, together);
  const groupIds = group.map((p) => p.id.deviceId);
  for (const a of groupIds) for (const b of groupIds) if (a < b) direct.forceReachable(a, b);
  const rnd = mulberry32(seed);
  // Battery / charger / Wi-Fi per together phone: P1 on a charger (car USB or the wall), the rest on battery.
  const wifiOf = (i: number) => (Array.isArray(o.wifi) ? !!o.wifi[i] : !!o.wifi);
  group.forEach((p, i) => p.router.setHubStatus({ bat: 40 + Math.floor(rnd() * 50), chg: i === (o.charging ?? 1), wifi: wifiOf(i) }));
  phones.forEach((p, i) => p.setState(i === 0 ? 'foreground' : 'sharing'));

  // The app's proximity check (fresh precise fixes within metres) names the crewmates beside each phone every 30 s.
  clock.every(30_000, () => {
    for (const p of group) p.router.setNearPeers(groupIds.filter((x) => x !== p.id.deviceId));
  });

  const drive = highwayDrive();
  const moving = where === 'car';
  let tick = 0;
  clock.every(1000, () => {
    tick++;
    const loc = drive.locations[tick % drive.locations.length]!;
    const period = moving ? 5 : 300;
    group.forEach((p, i) => {
      if ((tick + i) % period === 0) void p.sendPresence(loc.lat, loc.lng, moving ? (loc.speed ?? 0) : 0);
    });
    phones.slice(together).forEach((p, i) => {
      if ((tick + i * 7) % 300 === 0) void p.sendPresence(45.65, -74.33, 0);
    });
  });

  // Outside crewmates message the group (acked): every 2 min a chat-like emote to a random together phone.
  const reports: DeliveryReport[] = [];
  for (const p of phones) p.router.onDelivery((r) => reports.push(r));
  const sentIds: string[] = [];
  clock.every(120_000, () => {
    const from = phones[together + Math.floor(rnd() * outside)]!;
    const to = group[Math.floor(rnd() * together)]!;
    if (!to.connected) return;
    void from.sendEmote(to.id.deviceId, 'hey').then((id) => id && sentIds.push(id));
  });

  let socketSum = 0;
  let socketSamples = 0;
  let keepaliveBytes = 0;
  const keepaliveOf = new Map<string, number>();
  clock.every(60_000, () => {
    for (const p of group) {
      const s = p.sockets(publicRelays.length);
      socketSum += s;
      socketSamples++;
      const b = (s * 60 * PING_BYTES) / 120;
      keepaliveBytes += b;
      keepaliveOf.set(p.id.deviceId, (keepaliveOf.get(p.id.deviceId) ?? 0) + b);
    }
  });

  let fallbackS: number | null = null;
  const kill = o.kill;
  if (kill) {
    clock.setTimeout(() => {
      const hub = group.find((p) => p.router.hubRole === 'hub');
      if (!hub) return;
      const hid = hub.id.deviceId;
      const at = clock.now();
      if (kill.mode === 'offline') hub.setState('offline');
      else {
        direct.muted.add(hid);
        hub.router.stop();
      }
      const check = () => {
        if (group.every((p) => p === hub || p.router.hubOf !== hid)) {
          fallbackS = (clock.now() - at) / 1000;
          return;
        }
        if (clock.now() - at < 120_000) clock.setTimeout(check, 250);
      };
      check();
    }, kill.atMin * 60_000);
  }

  await clock.runUntil(T0 + durationMin * 60_000 + 60_000);

  const hours = Math.max(1e-9, (together * durationMin) / 60);
  const directKB = groupIds.reduce((a, id) => a + (direct.bytesIn.get(id) ?? 0) + (direct.bytesOut.get(id) ?? 0), 0) / 1024 / hours;
  const perHour = durationMin / 60;
  const mobileOf = (id: string, i: number) =>
    wifiOf(i)
      ? 0
      : ((relays.bytesIn.get(id) ?? 0) + (relays.bytesOut.get(id) ?? 0) + (keepaliveOf.get(id) ?? 0) + (direct.bytesIn.get(id) ?? 0) + (direct.bytesOut.get(id) ?? 0)) / 1024 / perHour;
  const mobiles = groupIds.map(mobileOf);
  const relay = dataReport(groupIds, relays, durationMin, keepaliveBytes);
  const roles = { hub: 0, member: 0, off: 0 };
  for (const p of group) roles[p.router.hubRole]++;
  const ok = reports.filter((r) => sentIds.includes(r.id) && r.ok && r.latencyMs <= 30_000).length;
  const outsideIds = new Set(phones.slice(together).map((p) => p.id.deviceId));
  const outsideSent = phones.slice(together).length * Math.floor((durationMin * 60) / 300);
  const seen = group.reduce((a, p) => a + new Set(p.received.filter((r) => r.kind === 'presence' && outsideIds.has(r.sender)).map((r) => `${r.sender}${r.sentAt}`)).size, 0);
  return {
    hub: o.hub,
    label: o.label ?? where,
    where,
    together,
    durationMin,
    relay,
    directKBPerH: directKB,
    mobileKBPerH: mobiles.reduce((a, x) => a + x, 0) / together,
    mobileMaxKBPerH: Math.max(...mobiles),
    socketsAvg: socketSamples ? socketSum / socketSamples : 0,
    roles,
    fallbackS,
    inbound: { sent: sentIds.length, ok },
    outsideFixesSeen: outsideSent ? seen / (outsideSent * together) : 1,
  };
}

const f = (x: number, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : '—');

/** Before/after table (MODELLED). */
export function renderGroupMarkdown(rows: GroupResult[]): string {
  const body = rows
    .map(
      (r) =>
        `| ${r.label} ×${r.together} | ${r.hub ? 'on' : 'off'} | ${f(r.relay.totalKBPerH)} | ${f(r.directKBPerH)} | ${f(r.mobileKBPerH)} / ${f(r.mobileMaxKBPerH)} | ${f(r.socketsAvg, 2)} | ${r.roles.hub}/${r.roles.member}/${r.roles.off} | ${r.inbound.ok}/${r.inbound.sent} | ${(r.outsideFixesSeen * 100).toFixed(0)}% | ${r.fallbackS === null ? '—' : f(r.fallbackS)} |`,
    )
    .join('\n');
  return `
### Group relay hub (D135): before / after (MODELLED, not measured)

Per phone in the group. Relay = relay payload frames + keep-alives (no TLS/TCP framing, add ~10-20 %). Direct = data-channel
bytes between the phones (in and out, with framing). Mobile = relay + keep-alives + direct for phones on cellular (a phone on
Wi-Fi counts 0): mean / worst phone. Fallback = seconds from the hub dying until no member still follows it ("offline": its
links drop; "frozen": links look up and only the silence timeout catches it).

| Group | Hub | Relay KB/h | Direct KB/h | Mobile KB/h mean / worst | Sockets | Hub/member/off | Acked in ≤30 s | Outside fixes seen | Fallback (s) |
|---|---|---|---|---|---|---|---|---|---|
${body}
`;
}
