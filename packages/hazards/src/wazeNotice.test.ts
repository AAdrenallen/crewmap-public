import { describe, expect, it } from 'vitest';
import { initialWazeNotice, WAZE_NOTICE, wazeNoticeStep, type WazeNoticeInput, type WazeNoticeState } from './wazeNotice';

function run(steps: Partial<WazeNoticeInput>[]): (string | null)[] {
  let st: WazeNoticeState = initialWazeNotice;
  return steps.map((s) => {
    const r = wazeNoticeStep(st, { active: true, wazeDown: false, now: 0, maneuverM: null, ...s });
    st = r.state;
    return r.notice;
  });
}

const M = WAZE_NOTICE.minIntervalMs;

describe('wazeNoticeStep', () => {
  it('says down at ride start when Waze is down, nothing when healthy', () => {
    expect(run([{ wazeDown: true }])).toEqual(['down']);
    expect(run([{ wazeDown: false }])).toEqual([null]);
  });

  it('announces healthy->down mid-ride and down->up once', () => {
    expect(run([{ now: 0 }, { now: 1000, wazeDown: true }, { now: 2000, wazeDown: true }, { now: 1000 + M, wazeDown: false }, { now: 2000 + M }])).toEqual([null, 'down', null, 'up', null]);
  });

  it('debounces flapping to at most one notice per interval', () => {
    const out = run([{ now: 0, wazeDown: true }, { now: 10, wazeDown: false }, { now: 20, wazeDown: true }, { now: 30, wazeDown: false }, { now: M, wazeDown: false }]);
    expect(out).toEqual(['down', null, null, null, 'up']);
  });

  it('a flap back to the announced state before the interval says nothing', () => {
    expect(run([{ now: 0, wazeDown: true }, { now: 10, wazeDown: false }, { now: 20, wazeDown: true }, { now: M + 1, wazeDown: true }])).toEqual(['down', null, null, null]);
  });

  it('defers while a maneuver is under 200 m, then speaks', () => {
    expect(run([{ wazeDown: true, maneuverM: 150 }, { now: 5, wazeDown: true, maneuverM: 50 }, { now: 9, wazeDown: true, maneuverM: 900 }])).toEqual([null, null, 'down']);
  });

  it('resets between rides', () => {
    let st = wazeNoticeStep(initialWazeNotice, { active: true, wazeDown: true, now: 0, maneuverM: null }).state;
    st = wazeNoticeStep(st, { active: false, wazeDown: true, now: 1, maneuverM: null }).state;
    expect(wazeNoticeStep(st, { active: true, wazeDown: true, now: M + 2, maneuverM: null }).notice).toBe('down');
  });
});
