import { describe, expect, it } from 'vitest';
import { ACTION, CATEGORY, categoryFor, commandFor, navigatePath, readData, routeFor, type NotifData } from './notifRoutes';

describe('readData', () => {
  it('keeps only known string fields', () => {
    expect(readData({ type: 'chat', chatId: 'c1', junk: 3, friendId: 5 })).toEqual({ type: 'chat', chatId: 'c1' });
    expect(readData(null)).toEqual({});
    expect(readData({ type: 'nope' })).toEqual({});
  });
});

describe('routeFor', () => {
  const cases: [NotifData, string][] = [
    [{ type: 'emote', friendId: 'f1' }, '/friend/f1'],
    [{ type: 'chat', chatId: 'crew:x' }, '/chat/crew%3Ax'],
    [{ type: 'arrival', friendId: 'f1', placeId: 'p1' }, '/place/p1'],
    [{ type: 'departure', friendId: 'f1', placeId: 'p1' }, '/place/p1'],
    [{ type: 'arrival', friendId: 'f1' }, '/friend/f1'],
    [{ type: 'departure', placeId: 'p1' }, '/place/p1'],
    [{ type: 'hazard', hazardId: 'h1' }, '/hazard/h1'],
    [{ type: 'trip', tripId: 't1' }, '/trips/t1'],
    [{ type: 'moment', friendId: 'f2' }, '/friend/f2'],
    [{ type: 'music' }, '/music'],
  ];
  it.each(cases)('%j -> %s', (d, path) => expect(routeFor(d)).toBe(path));
  it('returns null without target', () => {
    expect(routeFor({ type: 'hazard' })).toBeNull();
    expect(routeFor({ type: 'crash' })).toBeNull();
    expect(routeFor({})).toBeNull();
    expect(routeFor({ type: 'driveAlong', friendId: 'a' })).toBe('/drive-along');
    expect(routeFor({ type: 'friendAlert', friendId: 'a' })).toBe('/friend/a');
  });
});

describe('categoryFor', () => {
  it('assigns action categories', () => {
    expect(categoryFor({ type: 'chat', chatId: 'c' })).toBe('chat');
    expect(categoryFor({ type: 'arrival', friendId: 'f' })).toBe('arrival');
    expect(categoryFor({ type: 'emote', friendId: 'f', preset: 'honkHonk' })).toBe('emote');
    expect(categoryFor({ type: 'emote', friendId: 'f', preset: 'custom' })).toBeUndefined();
    expect(categoryFor({ type: 'departure', friendId: 'f' })).toBe('arrival');
    expect(categoryFor({ type: 'departure' })).toBeUndefined();
  });
});

describe('commandFor', () => {
  const chat: NotifData = { type: 'chat', chatId: 'c1' };
  it('replies with text, opens the chat without text', () => {
    expect(commandFor(ACTION.reply, chat, ' hi ')).toEqual({ kind: 'reply', chatId: 'c1', text: 'hi' });
    expect(commandFor(ACTION.reply, chat, '  ')).toEqual({ kind: 'open', path: '/chat/c1' });
  });
  it('marks read, navigates, sends back', () => {
    expect(commandFor(ACTION.markRead, chat)).toEqual({ kind: 'markRead', chatId: 'c1' });
    expect(commandFor(ACTION.navigate, { type: 'arrival', friendId: 'f', placeName: 'P' })).toEqual({ kind: 'navigate', friendId: 'f', placeName: 'P' });
    expect(commandFor(ACTION.sendBack, { type: 'emote', friendId: 'f', preset: 'hurryUp' })).toEqual({ kind: 'sendBack', friendId: 'f', preset: 'hurryUp' });
    expect(commandFor(ACTION.sendBack, { type: 'emote', friendId: 'f', preset: 'custom' })).toEqual({ kind: 'open', path: '/friend/f' });
  });
  it('quick ping buttons send their ping, even on a custom clip', () => {
    expect(commandFor(ACTION.pingThink, { type: 'emote', friendId: 'f', preset: 'custom' })).toEqual({ kind: 'sendBack', friendId: 'f', preset: 'thinkingOfYou' });
    expect(commandFor(ACTION.pingOmw, { type: 'emote', friendId: 'f', preset: 'honkHonk' })).toEqual({ kind: 'sendBack', friendId: 'f', preset: 'onMyWay' });
    expect(commandFor(ACTION.pingOmw, { type: 'emote' })).toBeNull();
  });
  it('falls back to the tap route', () => {
    expect(commandFor('expo.default', { type: 'hazard', hazardId: 'h' })).toEqual({ kind: 'open', path: '/hazard/h' });
    expect(commandFor('x', {})).toBeNull();
  });
  it('routes iOS copilot quick-action notification buttons', () => {
    expect(commandFor(ACTION.copilotBrake, { type: 'copilot' })).toEqual({ kind: 'copilotFlag', hazard: 'brake' });
    expect(commandFor(ACTION.copilotPothole, { type: 'copilot' })).toEqual({ kind: 'copilotFlag', hazard: 'pothole' });
    expect(commandFor(ACTION.copilotOpen, { type: 'copilot' })).toEqual({ kind: 'open', path: '/copilot' });
    expect(commandFor('expo.default', { type: 'copilot' })).toEqual({ kind: 'open', path: '/copilot' });
  });
});

describe('navigatePath', () => {
  it('encodes the name', () => expect(navigatePath('A B', 1.5, -2)).toBe('/route?name=A%20B&lat=1.5&lng=-2'));
});

describe('nav overlay actions', () => {
  it('maps Always off to a command', () => {
    expect(commandFor(ACTION.overlayOff, { type: 'overlay' })).toEqual({ kind: 'overlayOff' });
  });
  it('keeps the overlay type through readData and has no route of its own', () => {
    expect(readData({ type: 'overlay' }).type).toBe('overlay');
    expect(routeFor({ type: 'overlay' })).toBeNull();
  });
});

describe('crew ping notification (D139)', () => {
  it('keeps its type, gets the reply category, and its buttons answer the pinger', () => {
    const d = readData({ type: 'crewPing', friendId: 'f' });
    expect(d).toEqual({ type: 'crewPing', friendId: 'f' });
    expect(categoryFor(d)).toBe(CATEGORY.crewPing);
    expect(routeFor(d)).toBe('/friend/f');
    expect(commandFor(ACTION.pingOmw, d)).toEqual({ kind: 'sendBack', friendId: 'f', preset: 'onMyWay' });
    expect(commandFor(ACTION.pingHere, d)).toEqual({ kind: 'sendBack', friendId: 'f', preset: 'imHere' });
    expect(categoryFor({ type: 'crewPing' })).toBeUndefined();
  });
});

describe('SOS notification actions (D80)', () => {
  it('assigns sos category and maps Route / Mute / Dismiss buttons', () => {
    const d = readData({ type: 'sos', friendId: 'f1' });
    expect(categoryFor(d)).toBe(CATEGORY.sos);
    expect(commandFor(ACTION.sosRoute, d)).toEqual({ kind: 'sosRoute', friendId: 'f1' });
    expect(commandFor(ACTION.sosMute, d)).toEqual({ kind: 'sosMute', friendId: 'f1' });
    expect(commandFor(ACTION.sosDismiss, d)).toEqual({ kind: 'sosDismiss', friendId: 'f1' });
    expect(categoryFor({ type: 'sos' })).toBeUndefined();
    expect(categoryFor(readData({ type: 'sos', friendId: 'f1', noActions: '1' }))).toBeUndefined();
  });
});
