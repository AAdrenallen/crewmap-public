/**
 * Simulate a tunnel GPS dropout scenario.
 * 
 * This fixture simulates 45 seconds of GPS signal loss in a tunnel, where no location updates are received.
 */
export async function simulateTunnelDropout(durationMs: number = 45000) {
  // In a real implementation this would generate synthetic data
  // that shows the behavior during GPS dropout
  
  return {
    timestamp: Date.now(),
    gpsData: [],
    duration: durationMs,
    type: 'tunnel_drop',
    description: `GPS signal lost for ${durationMs / 1000} seconds`,
  };
}