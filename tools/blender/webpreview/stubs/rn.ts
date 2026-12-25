export const AppState = { currentState: 'active', addEventListener: () => ({ remove: () => undefined }) };
export const Platform = { OS: 'android' };
/** Screen density the map-size sheets are judged at (?density=). */
export const PixelRatio = { get: () => Number(new URLSearchParams(location.search).get('density') ?? 3) };
