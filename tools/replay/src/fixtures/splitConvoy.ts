/**
 * Simulate split convoy scenario.
 * 
 * This fixture simulates a convoy that splits into two groups due to GPS issues or other factors.
 */
export async function simulateSplitConvoy() {
  // In a real implementation this would generate synthetic data
  // that shows the behavior during convoy splitting
  
  return {
    split: true,
    timestamp: Date.now(),
    description: 'Convoy split into two groups',
    groupCount: 2,
    type: 'split_convoy',
  };
}