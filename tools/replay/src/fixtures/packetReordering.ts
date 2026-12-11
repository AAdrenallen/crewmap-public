/**
 * Simulate out-of-order/duplicated WebSocket packets.
 * 
 * This fixture simulates network conditions where packets arrive out of order or are duplicated.
 */
export async function simulatePacketReordering() {
  // In a real implementation this would generate synthetic data
  // that shows the behavior during packet reordering
  
  return {
    packets: [
      { id: 'p1', timestamp: Date.now() - 1000, data: 'data1' },
      { id: 'p3', timestamp: Date.now() - 800, data: 'data3' }, 
      { id: 'p2', timestamp: Date.now() - 900, data: 'data2' }, // Out of order
      { id: 'p4', timestamp: Date.now(), data: 'data4' },
    ],
    reordered: true,
    duplicates: 1,
    description: 'Simulated out-of-order/duplicated WebSocket packets',
  };
}