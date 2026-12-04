import { describe, expect, it } from 'vitest';
import { NATIVE_CAPS, imuSamples, imuSourceKind, nativeCaps, netState } from './nativeCaps';

const f = () => undefined;
const full = { imuStart: f, imuStop: f, netStart: f, netStop: f, netCurrent: f, wifiSsid: f };

describe('D108 native capability detection', () => {
  it('an old dev client without the D108 functions reports nothing', () => {
    const old = { startActivityUpdates: f, sosShow: f };
    expect(nativeCaps(old)).toEqual({ linearAccel: false, netCallback: false, wifiName: false });
    expect(nativeCaps(null)).toEqual({ linearAccel: false, netCallback: false, wifiName: false });
  });

  it('a D108 binary reports every capability', () => {
    expect(nativeCaps(full)).toEqual({ linearAccel: true, netCallback: true, wifiName: true });
    expect(NATIVE_CAPS).toHaveLength(3);
  });

  it('a partial binary only reports what it can call', () => {
    expect(nativeCaps({ imuStart: f, netStart: f, netStop: f })).toEqual({ linearAccel: false, netCallback: false, wifiName: false });
    expect(nativeCaps({ ...full, wifiSsid: 'x' })).toMatchObject({ wifiName: false });
  });
});

describe('D108 IMU source selection', () => {
  it('uses the native stream only when the binary has it and the phone has a sensor', () => {
    expect(imuSourceKind(full, 'linear')).toBe('native');
    expect(imuSourceKind(full, 'accel')).toBe('native');
    expect(imuSourceKind(full, null)).toBe('expo');
    expect(imuSourceKind({}, 'linear')).toBe('expo');
  });

  it('unpacks a batch in order and drops malformed samples', () => {
    expect(imuSamples({ t: [1, 2, 3], m: [0.1, Number.NaN, 0.3] })).toEqual([
      [1, 0.1],
      [3, 0.3],
    ]);
    expect(imuSamples({ t: [1, 2], m: [0.5] })).toEqual([[1, 0.5]]);
    expect(imuSamples({ t: null, m: null })).toEqual([]);
    expect(imuSamples({ t: [1], m: [-1] })).toEqual([]);
  });
});

describe('D108 connectivity mapping', () => {
  it('available but not yet validated (1 bar) stays offline', () => {
    expect(netState({ kind: 'available', internet: true, validated: false, transport: 'cellular' }).online).toBe(false);
  });

  it('validated internet is online, with transport and signal', () => {
    expect(netState({ kind: 'caps', internet: true, validated: true, transport: 'cellular', signal: -110 })).toEqual({
      online: true,
      wifi: false,
      transport: 'cellular',
      validated: true,
      signal: -110,
    });
    expect(netState({ kind: 'caps', internet: true, validated: true, transport: 'wifi' })).toMatchObject({ wifi: true, signal: null });
  });

  it('lost is offline whatever else the event carries', () => {
    expect(netState({ kind: 'lost', internet: true, validated: true, transport: 'wifi' })).toMatchObject({ online: false, wifi: false, transport: 'none' });
  });
});
