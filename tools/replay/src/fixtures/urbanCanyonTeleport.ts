/**
 * Simulate 500m urban-canyon teleport scenario.
 * 
 * This fixture simulates GPS location jumping by 500 meters in an urban canyon environment.
 */
export async function simulateUrbanCanyonTeleport(distanceM: number = 500) {
  // In a real implementation this would generate synthetic data
  // that shows the behavior during urban canyon teleportation
  
  return {
    distance: distanceM,
    locationChange: true,
    description: `GPS location teleported by ${distanceM} meters`,
    type: 'urban_canyon_teleport',
    timestamp: Date.now(),
  };
}