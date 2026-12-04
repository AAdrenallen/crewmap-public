import { describe, expect, it } from 'vitest';
import { DEFAULT_SHARING, planRideCards, rideCardVis } from '../src';

const pol = (o = {}) => ({ ...DEFAULT_SHARING, ...o });
const crew = (policy = pol({ rideCard: true })) => [{ id: 'c1', members: ['me', 'a', 'b'], policy }];

describe('planRideCards', () => {
  it('is off by default', () => expect(planRideCards(crew(pol()), 'me', {})).toEqual([]));
  it('one crew card when everyone qualifies', () => {
    const r = planRideCards(crew(), 'me', {});
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ kind: 'crew', crewId: 'c1' });
  });
  it('a friend with the override off gets nothing; the rest get 1:1', () => {
    const r = planRideCards(crew(), 'me', { a: { rideCard: false } });
    expect(r).toEqual([{ kind: 'friend', friendId: 'b', vis: expect.anything() }]);
  });
  it('a friend override can turn it on when the crew is off', () => {
    const r = planRideCards(crew(pol()), 'me', { a: { rideCard: true } });
    expect(r.map((x) => x.kind === 'friend' && x.friendId)).toEqual(['a']);
  });
  it('stats off hides the card; crew card uses the intersection of fields', () => {
    expect(planRideCards(crew(), 'me', { a: { stats: false }, b: { stats: false } })).toEqual([]);
    const r = planRideCards(crew(), 'me', { a: { statsVis: { topSpeed: false } } });
    expect(r[0]).toMatchObject({ kind: 'crew', vis: { topSpeed: false, distance: true } });
  });
  it('route follows the location precision and needs trips', () => {
    expect(rideCardVis(pol())).toMatchObject({ route: true, cellM: 0 });
    expect(rideCardVis(pol({ location: 'approx' }))).toMatchObject({ route: true, cellM: 2000 });
    expect(rideCardVis(pol({ location: 'city' }))).toMatchObject({ route: true, cellM: 20_000 });
    expect(rideCardVis(pol({ location: 'hidden' })).route).toBe(false);
    expect(rideCardVis(pol({ trips: false })).route).toBe(false);
  });
  it('a friend my location is hidden from gets no card', () => {
    const r = planRideCards(crew(), 'me', { a: { location: 'hidden' } });
    expect(r).toEqual([{ kind: 'friend', friendId: 'b', vis: expect.objectContaining({ cellM: 0 }) }]);
  });
  it('mixed precisions split into 1:1 cards, each at its own precision', () => {
    const r = planRideCards(crew(), 'me', { a: { location: 'approx' } });
    expect(r).toEqual([
      { kind: 'friend', friendId: 'a', vis: expect.objectContaining({ cellM: 2000 }) },
      { kind: 'friend', friendId: 'b', vis: expect.objectContaining({ cellM: 0 }) },
    ]);
  });
  it('a coarse crew still gets one crew card at its precision', () => {
    const r = planRideCards(crew(pol({ rideCard: true, location: 'city' })), 'me', {});
    expect(r[0]).toMatchObject({ kind: 'crew', vis: { cellM: 20_000 } });
  });
});
