import { describe, expect, it } from 'vitest';
import { chatHeadDockX, chatHeadDrop } from './chatHead';

describe('chat head drop', () => {
  it('bottom hides once, top hides for the ride, middle docks', () => {
    expect(chatHeadDrop(900, 1000)).toBe('hideOnce');
    expect(chatHeadDrop(80, 1000)).toBe('hideRide');
    expect(chatHeadDrop(500, 1000)).toBe('dock');
    expect(chatHeadDrop(500, 0)).toBe('dock');
  });
  it('docks to the nearest side', () => {
    expect(chatHeadDockX(100, 400)).toBe(8);
    expect(chatHeadDockX(300, 400)).toBe(400 - 64 - 8);
  });
});
