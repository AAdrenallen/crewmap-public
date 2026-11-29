import { calibrateEta as calibrate, etaFactor, parseEtaCalibration, updateEtaCalibration, type EtaCalibration, type EtaContext } from '@crewmap/shared/navigation';
import { kvGet, kvSet } from './db';

/** Personal ETA calibration (actual / expected without stops, per context). On-device kv only: never synced to a crew. */
const KEY = 'etaCalibration';
let cal: EtaCalibration = {};
let loaded = false;

export async function loadEtaCalibration(): Promise<void> {
  if (loaded) return;
  loaded = true;
  cal = parseEtaCalibration(await kvGet<unknown>(KEY, {}));
}

export function calibrateEta(expectedS: number, context: EtaContext): number {
  return calibrate(expectedS, context, cal);
}

export function etaCalibrationFactor(context: EtaContext): number {
  return etaFactor(context, cal);
}

export async function recordEtaCalibration(context: EtaContext, expectedS: number, actualS: number): Promise<void> {
  await loadEtaCalibration();
  cal = updateEtaCalibration(cal, context, expectedS, actualS);
  await kvSet(KEY, cal);
}
