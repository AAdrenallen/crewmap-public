import { initMapboxToken } from './mapbox';
import { ApiKeys } from './apiKeys';

/**
 * Initialize the core application modules
 */
export async function initCore(): Promise<void> {
  // Initialize API keys system
  await ApiKeys.init();
  
  // Initialize Mapbox token (will check BYOK first, then fallback to default)
  await initMapboxToken();
}
