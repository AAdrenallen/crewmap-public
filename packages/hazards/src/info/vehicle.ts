import type { HttpGet } from '../types';

/**
 * API #6: Zero-key, on-demand vehicle enrichment (~3–10 KB per lookup, 0 background cellular cost):
 * - NHTSA vPIC VIN decoder (`vpic.nhtsa.dot.gov`)
 * - FuelEconomy.gov EPA/DOE efficiency & fuel-grade API (`Accept: application/json`)
 * - NHTSA & Transport Canada safety recall lookups
 */
export const NHTSA_VPIC_URL = 'https://vpic.nhtsa.dot.gov/api/vehicles/decodevinvalues';
export const NHTSA_RECALLS_URL = 'https://api.nhtsa.gov/recalls/recallsByVehicle';
export const TC_RECALLS_URL = 'https://data.tc.gc.ca/v1.3/api/eng/vehicle-recall-database/recall-summary';
export const FUEL_ECONOMY_URL = 'https://www.fueleconomy.gov/ws/rest/vehicle';

export interface VehicleProfile {
  year: number;
  make: string;
  model: string;
  vin?: string;
  trim?: string;
  fuelGrade?: 'regular' | 'premium' | 'diesel';
  isElectric?: boolean;
  /** Combined consumption in L/100 km (computed from EPA combined MPG). */
  combL100?: number;
  cityL100?: number;
  hwyL100?: number;
  /** Combined EV energy use in kWh/100 km when electric/PHEV. */
  evKwh100?: number;
  /** Rated EPA range in km when available. */
  rangeKm?: number;
  /** Cached recall summary count & timestamp (re-checked ≤ once per 7 days on Wi-Fi). */
  recallCount?: number;
  recallsCheckedAt?: number;
}

export interface FuelEconomyOption {
  value: string;
  text: string;
}

const MPG_TO_L100 = 235.214583;
const KWH_100MI_TO_100KM = 1 / 1.609344;
const MI_TO_KM = 1.609344;

const posNum = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

export const mpgToL100 = (mpg: number): number => Math.round((MPG_TO_L100 / mpg) * 10) / 10;

export function inferFuelGrade(fuelTypeRaw: string): { fuelGrade?: 'regular' | 'premium' | 'diesel'; isElectric?: boolean } {
  const s = fuelTypeRaw.toLowerCase();
  if (s.includes('electric') && !s.includes('gasoline')) return { isElectric: true };
  if (s.includes('diesel')) return { fuelGrade: 'diesel' };
  if (s.includes('premium') || s.includes('midgrade')) return { fuelGrade: 'premium' };
  if (s.includes('regular') || s.includes('gasoline') || s.includes('e85')) return { fuelGrade: 'regular' };
  return {};
}

export function cleanVin(vin: string): string | null {
  const cleaned = vin.trim().toUpperCase().replace(/[^A-HJ-NPR-Z0-9]/g, '');
  return cleaned.length === 17 ? cleaned : null;
}

export async function decodeVin(vin: string, http: HttpGet): Promise<{ year: number; make: string; model: string; vin: string; fuelType: string } | null> {
  const clean = cleanVin(vin);
  if (!clean) return null;
  const res = await http(`${NHTSA_VPIC_URL}/${clean}?format=json`, { Accept: 'application/json' });
  if (res.status !== 200) return null;
  const data = (await res.json()) as { Results?: Record<string, string>[] };
  const row = data.Results?.[0];
  if (!row) return null;
  const year = posNum(row.ModelYear);
  const make = (row.Make ?? '').trim();
  const model = (row.Model ?? '').trim();
  if (!year || !make || !model) return null;
  return { year: Math.round(year), make, model, vin: clean, fuelType: (row.FuelTypePrimary ?? '').trim() };
}

function normalizeMenuList(raw: unknown): FuelEconomyOption[] {
  if (!raw || typeof raw !== 'object') return [];
  const item = (raw as { menuItem?: unknown }).menuItem;
  const arr = Array.isArray(item) ? item : item ? [item] : [];
  return arr
    .map((x) => {
      const o = x as { value?: unknown; text?: unknown };
      return { value: String(o.value ?? '').trim(), text: String(o.text ?? '').trim() };
    })
    .filter((x) => x.value && x.text);
}

/** Looks up matching EPA/DOE vehicle menu options for `(year, make, model)`. */
export async function lookupFuelEconomyOptions(year: number, make: string, model: string, http: HttpGet): Promise<FuelEconomyOption[]> {
  const y = Math.round(year);
  if (y < 1984 || y > 2030 || !make.trim() || !model.trim()) return [];
  const url = `${FUEL_ECONOMY_URL}/menu/options?year=${y}&make=${encodeURIComponent(make.trim())}&model=${encodeURIComponent(model.trim())}`;
  const res = await http(url, { Accept: 'application/json' });
  if (res.status !== 200) return [];
  return normalizeMenuList(await res.json());
}

/** Fetches detailed MPG / EV kWh/100 km / range specs for a FuelEconomy.gov vehicle ID. */
export async function fetchFuelEconomyVehicle(id: string, http: HttpGet): Promise<Partial<VehicleProfile> | null> {
  const cleanId = id.trim();
  if (!/^\d{1,8}$/.test(cleanId)) return null;
  const res = await http(`${FUEL_ECONOMY_URL}/${cleanId}`, { Accept: 'application/json' });
  if (res.status !== 200) return null;
  const d = (await res.json()) as Record<string, unknown>;
  const combMpg = posNum(d.comb08);
  const cityMpg = posNum(d.city08);
  const hwyMpg = posNum(d.highway08);
  const combE = posNum(d.combE);
  const rangeMi = posNum(d.range);
  const fuelType = String(d.fuelType1 ?? d.fuelType ?? '');
  const inferred = inferFuelGrade(fuelType);
  return {
    ...(typeof d.trany === 'string' && d.trany.trim() ? { trim: d.trany.trim() } : {}),
    ...inferred,
    ...(combMpg && !inferred.isElectric ? { combL100: mpgToL100(combMpg) } : {}),
    ...(cityMpg && !inferred.isElectric ? { cityL100: mpgToL100(cityMpg) } : {}),
    ...(hwyMpg && !inferred.isElectric ? { hwyL100: mpgToL100(hwyMpg) } : {}),
    ...(combE ? { evKwh100: Math.round(combE * KWH_100MI_TO_100KM * 10) / 10 } : {}),
    ...(rangeMi ? { rangeKm: Math.round(rangeMi * MI_TO_KM) } : {}),
  };
}

export interface RecallSummary {
  count: number;
  titles: string[];
}

/** Fetches open safety recalls from NHTSA (USA) for `(year, make, model)`. Returns `null` when unavailable. */
export async function fetchNhtsaRecalls(year: number, make: string, model: string, http: HttpGet): Promise<RecallSummary | null> {
  const url = `${NHTSA_RECALLS_URL}?make=${encodeURIComponent(make.trim())}&model=${encodeURIComponent(model.trim())}&modelYear=${Math.round(year)}`;
  const res = await http(url, { Accept: 'application/json' });
  if (res.status !== 200) return null;
  const body = (await res.json()) as { results?: { Component?: string; Summary?: string }[] };
  if (!Array.isArray(body.results)) return null;
  const list = body.results;
  return {
    count: list.length,
    titles: list.slice(0, 5).map((r) => String(r.Component ?? r.Summary ?? '').trim()).filter(Boolean),
  };
}

/** Fetches safety recalls from Transport Canada (Canada) for `(year, make, model)`. Returns `null` when unavailable. */
export async function fetchTransportCanadaRecalls(year: number, make: string, model: string, http: HttpGet): Promise<RecallSummary | null> {
  const y = Math.round(year);
  const url = `${TC_RECALLS_URL}/make-name/${encodeURIComponent(make.trim())}/model-name/${encodeURIComponent(model.trim())}/year-range/${y}-${y}?format=json`;
  const res = await http(url, { Accept: 'application/json' });
  if (res.status !== 200) return null;
  const body = (await res.json()) as { ResultSet?: { Literal?: string; Name?: string }[][] };
  if (!Array.isArray(body.ResultSet)) return null;
  const rows = body.ResultSet;
  return {
    count: rows.length,
    titles: rows
      .slice(0, 5)
      .map((row) => row.find((c) => c.Name === 'SYSTEM_TYPE_ETXT')?.Literal?.trim() ?? '')
      .filter(Boolean),
  };
}

/** High-level one-shot helper for Gas settings: looks up EPA/DOE efficiency + recalls in parallel. */
export async function lookupVehicleDetails(
  input: { year: number; make: string; model: string; vin?: string },
  http: HttpGet,
  country: 'ca' | 'us' = 'ca',
): Promise<VehicleProfile> {
  const [options, recalls] = await Promise.all([
    lookupFuelEconomyOptions(input.year, input.make, input.model, http).catch(() => []),
    (country === 'ca'
      ? fetchTransportCanadaRecalls(input.year, input.make, input.model, http)
      : fetchNhtsaRecalls(input.year, input.make, input.model, http)
    ).catch(() => null),
  ]);
  const spec = options[0] ? await fetchFuelEconomyVehicle(options[0].value, http).catch(() => null) : null;
  return {
    year: Math.round(input.year),
    make: input.make.trim(),
    model: input.model.trim(),
    ...(input.vin ? { vin: input.vin } : {}),
    ...spec,
    ...(recalls !== null ? { recallCount: recalls.count, recallsCheckedAt: Date.now() } : {}),
  };
}
