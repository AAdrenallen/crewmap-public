/**
 * Simulate device clock skew scenario.
 * 
 * This fixture simulates a device clock that is skewed by a certain amount of time.
 */
export async function simulateDeviceClockSkew(skewMs: number = 30000) {
  // In a real implementation this would generate synthetic data
  // that shows the behavior during device clock skew
  
  return {
    skewMs: skewMs,
    timestamp: Date.now(),
    description: `Device clock skewed by ${skewMs / 1000} seconds`,
    type: 'clock_skew',
  };
}