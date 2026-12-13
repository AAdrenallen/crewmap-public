export const DASHCAM = {
  fpsMax: 2,
  fpsLowBattery: 1,
  minBatteryPct: 20,
  chargingOnlyDefault: true,
  confirmFrames: 2,
  confirmIou: 0.3,
  /** Upper sky/hood fraction excluded from detections to cut false positives without hurting road potholes. */
  roiMinYFrac: 0.35,
  cooldownMs: 120_000,
  spotRadiusM: 30,
  minSpeedKmh: 15,
  shutoffThermal: ['serious', 'critical'] as const,
  input: 416,
  padValue: 114,
  nmsIou: 0.45,
  confPothole: 0.5,
  confRough: 0.4,
} as const;
