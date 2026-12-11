/**
 * Simulate freezing-rain/black-ice fusion burst scenario.
 * 
 * This fixture simulates hazardous weather conditions that create black ice and freezing rain.
 */
export async function simulateFreezingRain() {
  // In a real implementation this would generate synthetic data
  // that shows the behavior during freezing rain conditions
  
  return {
    hazards: [
      { type: 'black_ice', intensity: 'high', location: { lat: 45.5, lng: -73.5 } },
      { type: 'freezing_rain', intensity: 'medium', location: { lat: 45.5, lng: -73.5 } },
    ],
    hazardCount: 2,
    timestamp: Date.now(),
    description: 'Freezing rain and black ice hazard burst',
    type: 'freezing_rain',
  };
}