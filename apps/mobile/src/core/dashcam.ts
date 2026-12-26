import { AppState } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import { create } from 'zustand';
import { platform, type Fix } from '@crewmap/platform';
import {
  DASHCAM,
  PotholeDebouncer,
  decodeYoloxOutput,
  letterboxRgbaToBgrNchw,
  mayRunDashcam,
  nextDashcamDelayMs,
  type DashcamPauseReason,
  type ThermalState,
} from '@crewmap/shared/dashcam';
import { useApp } from './store';

export interface DashcamStatus {
  active: boolean;
  fps: number;
  pausedReason: DashcamPauseReason | null;
  detectionsCount: number;
  runtimeAvailable: boolean;
  /** A detection model is loaded (`setSession`). Until then the feature is hidden and does nothing. */
  modelReady: boolean;
}

export const useDashcam = create<DashcamStatus>(() => ({
  active: false,
  fps: 0,
  pausedReason: 'off',
  detectionsCount: 0,
  runtimeAvailable: false,
  modelReady: false,
}));

export interface DashcamInferenceSession {
  run(inputBgrNchw: Float32Array, inputSize: number): Promise<Float32Array | readonly number[] | null>;
}

/**
 * Battery-thrifty T4 dashcam controller (iOS & Android):
 * - Zero timers, listeners, or frame allocations when disabled, backgrounded, or parked.
 * - Subscribes to battery updates only while foreground + driving + opted-in.
 * - Enforces charging-only default, < 20% shutoff, power-save mode, thermal shutoff, and 2-frame IoU debounce.
 */
export class DashcamController {
  private readonly debouncer = new PotholeDebouncer();
  private offs: (() => void)[] = [];
  private batteryOff: (() => void) | null = null;
  private reconcileChain: Promise<void> = Promise.resolve();
  private running = false;
  private foreground = AppState.currentState === 'active';
  private battery: { level: number | null; charging: boolean } = { level: 100, charging: false };
  private powerSave = false;
  private thermal: ThermalState = null;
  private lastFrameAt = 0;
  private inferInFlight = false;
  private wasAboveSpeed = false;
  private tensorBuf: Float32Array | null = null;
  private session: DashcamInferenceSession | null = null;

  constructor(private readonly reportPothole: (fix: Fix) => void) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    const appSub = AppState.addEventListener('change', (st) => {
      this.foreground = st === 'active';
      this.scheduleReconcile();
    });
    const storeUnsub = useApp.subscribe((st, prev) => {
      const aboveSpeed = (st.fix?.speed ?? 0) * 3.6 >= DASHCAM.minSpeedKmh;
      const speedCrossed = st.settings.dashcamEnabled && this.foreground && st.driving && aboveSpeed !== this.wasAboveSpeed;
      if (
        st.driving !== prev.driving ||
        st.settings.dashcamEnabled !== prev.settings.dashcamEnabled ||
        st.settings.dashcamChargingOnly !== prev.settings.dashcamChargingOnly ||
        speedCrossed
      ) {
        this.wasAboveSpeed = aboveSpeed;
        this.scheduleReconcile();
      }
    });
    this.offs.push(() => appSub.remove(), storeUnsub);
    this.scheduleReconcile();
  }

  stop(): void {
    this.running = false;
    for (const off of this.offs.splice(0)) off();
    this.stopPowerWatch();
    this.tensorBuf = null;
    this.debouncer.resetStreak();
    useDashcam.setState({ active: false, fps: 0, pausedReason: 'off' });
  }

  reset(): void {
    this.stop();
    useDashcam.setState({ active: false, fps: 0, pausedReason: 'off', detectionsCount: 0 });
  }

  setSession(session: DashcamInferenceSession | null): void {
    this.session = session;
    useDashcam.setState({ runtimeAvailable: Boolean(session) || hasOptionalOrtNative(), modelReady: Boolean(session) });
    this.scheduleReconcile();
  }

  setThermalState(thermal: ThermalState): void {
    this.thermal = thermal;
    this.scheduleReconcile();
  }

  private scheduleReconcile(): void {
    this.reconcileChain = this.reconcileChain
      .then(() => this.reconcile())
      .catch(() => undefined);
  }

  private stopPowerWatch(): void {
    if (this.batteryOff) {
      this.batteryOff();
      this.batteryOff = null;
    }
  }

  private async reconcile(): Promise<void> {
    const st = useApp.getState();
    const optIn = st.settings.dashcamEnabled;
    // No model loaded: no battery watch and never "active" (nothing would run).
    if (!this.running || !optIn || !this.session) {
      this.stopPowerWatch();
      this.debouncer.resetStreak();
      useDashcam.setState({ active: false, fps: 0, pausedReason: 'off' });
      return;
    }
    if (!this.foreground) {
      this.stopPowerWatch();
      this.debouncer.resetStreak();
      useDashcam.setState({ active: false, fps: 0, pausedReason: 'background' });
      return;
    }
    if (!st.driving) {
      this.stopPowerWatch();
      this.debouncer.resetStreak();
      useDashcam.setState({ active: false, fps: 0, pausedReason: 'parked' });
      return;
    }

    if (!this.batteryOff) {
      const [bat, ps] = await Promise.all([
        platform.power.battery().catch(() => ({ level: 100, charging: false })),
        platform.power.powerSave?.().catch(() => false) ?? Promise.resolve(false),
      ]);
      const nowSt = useApp.getState();
      if (!this.running || !this.foreground || !nowSt.driving || !nowSt.settings.dashcamEnabled) {
        this.stopPowerWatch();
        this.debouncer.resetStreak();
        useDashcam.setState({
          active: false,
          fps: 0,
          pausedReason: !this.running || !nowSt.settings.dashcamEnabled ? 'off' : !this.foreground ? 'background' : 'parked',
        });
        return;
      }
      this.battery = bat;
      this.powerSave = ps;
      this.stopPowerWatch();
      this.batteryOff = platform.power.onBattery((b) => {
        this.battery = b;
        if ((useApp.getState().settings.dashcamChargingOnly && !b.charging) || (!b.charging && (b.level === null || b.level < 20))) {
          if (this.running) this.applyGate();
          return;
        }
        void (platform.power.powerSave?.().catch(() => this.powerSave) ?? Promise.resolve(this.powerSave)).then((s) => {
          this.powerSave = s;
          if (this.running) this.applyGate();
        });
      });
    } else {
      this.powerSave = await (platform.power.powerSave?.().catch(() => this.powerSave) ?? Promise.resolve(this.powerSave));
    }
    this.applyGate();
  }

  private applyGate(): void {
    const st = useApp.getState();
    const speedKmh = Math.max(0, (st.fix?.speed ?? 0) * 3.6);
    const gate = mayRunDashcam({
      optIn: st.settings.dashcamEnabled,
      foreground: this.foreground,
      driving: st.driving,
      charging: this.battery.charging,
      chargingOnly: st.settings.dashcamChargingOnly,
      batteryPct: this.battery.level ?? (this.battery.charging ? 100 : 0),
      powerSave: this.powerSave,
      thermal: this.thermal,
      speedKmh,
    });
    const runtimeAvailable = Boolean(this.session) || hasOptionalOrtNative();
    const cur = useDashcam.getState();
    if (!gate.ok) {
      this.debouncer.resetStreak();
      if (cur.active === false && cur.fps === 0 && cur.pausedReason === gate.reason && cur.runtimeAvailable === runtimeAvailable) return;
      useDashcam.setState({
        active: false,
        fps: 0,
        pausedReason: gate.reason,
        runtimeAvailable,
      });
      return;
    }
    if (cur.active === true && cur.fps === gate.fps && cur.pausedReason === null && cur.runtimeAvailable === runtimeAvailable) return;
    useDashcam.setState({
      active: true,
      fps: gate.fps,
      pausedReason: null,
      runtimeAvailable,
    });
  }

  /**
   * Process one foreground camera RGBA frame under FPS, battery, thermal, and multi-frame debounce guards.
   * No-ops cheaply whenever paused or throttled.
   */
  async onFrame(
    rgba: Uint8Array | Uint8ClampedArray,
    width: number,
    height: number,
    fix: Fix | null,
    now: number = Date.now(),
  ): Promise<boolean> {
    if (this.inferInFlight || !fix) return false;
    const status = useDashcam.getState();
    if (!status.active || status.fps <= 0 || Math.max(0, (fix.speed ?? 0) * 3.6) < DASHCAM.minSpeedKmh) return false;
    if (nextDashcamDelayMs(this.lastFrameAt, now, status.fps) > 0) return false;
    if (!this.session) return false;

    this.lastFrameAt = now;
    this.inferInFlight = true;
    try {
      const planeNeed = 3 * DASHCAM.input * DASHCAM.input;
      if (!this.tensorBuf || this.tensorBuf.length !== planeNeed) this.tensorBuf = new Float32Array(planeNeed);
      const { tensor } = letterboxRgbaToBgrNchw(rgba, width, height, DASHCAM.input, DASHCAM.padValue, this.tensorBuf);
      const raw = await this.session.run(tensor, DASHCAM.input);
      if (!this.running || !useDashcam.getState().active) return false;
      if (!raw || raw.length < 7) return false;
      const numBoxes = Math.floor(raw.length / 7);
      const boxes = decodeYoloxOutput(raw, numBoxes);
      const confirmed = this.debouncer.push(boxes, { lat: fix.lat, lng: fix.lng }, now);
      if (!confirmed) return false;
      useDashcam.setState((s) => ({ detectionsCount: s.detectionsCount + 1 }));
      this.reportPothole(fix);
      return true;
    } finally {
      this.inferInFlight = false;
    }
  }
}

function hasOptionalOrtNative(): boolean {
  try {
    return Boolean(requireOptionalNativeModule('Onnxruntime'));
  } catch {
    return false;
  }
}
