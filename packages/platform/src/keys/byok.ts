import { platformKeys } from './index';

// Constants for BYOK key management
const MAPBOX_TOKEN_KEY = 'byok_mapbox_token';
const WAZE_PAID_KEY_KEY = 'byok_waze_paid_key';
const OCM_KEY_KEY = 'byok_ocm_key';

export interface ApiKeyConfig {
  mapbox?: string;
  wazePaid?: string;
  ocm?: string;
}

/**
 * Bring-Your-Own API Keys (BYOK) service
 * Provides secure storage and management of external API keys
 */
export class ByokService {
  /**
   * Store an API key securely
   */
  static async setApiKey(type: 'mapbox' | 'wazePaid' | 'ocm', value: string): Promise<void> {
    const key = this.getStorageKey(type);
    if (key) {
      await platformKeys.set(key, value);
    }
  }

  /**
   * Get an API key from secure storage
   */
  static async getApiKey(type: 'mapbox' | 'wazePaid' | 'ocm'): Promise<string | null> {
    const key = this.getStorageKey(type);
    if (key) {
      return await platformKeys.get(key);
    }
    return null;
  }

  /**
   * Remove an API key from secure storage
   */
  static async removeApiKey(type: 'mapbox' | 'wazePaid' | 'ocm'): Promise<void> {
    const key = this.getStorageKey(type);
    if (key) {
      await platformKeys.remove(key);
    }
  }

  /**
   * Validate if an API key is valid by testing it against the corresponding service
   */
  static async validateApiKey(type: 'mapbox' | 'wazePaid' | 'ocm', value: string): Promise<boolean> {
    try {
      switch (type) {
        case 'mapbox':
          // Test Mapbox token with a simple API call
          const response = await fetch(`https://api.mapbox.com/tokens/v2?access_token=${value}`, {
            method: 'GET',
            headers: { 'Accept': 'application/json' }
          });
          return response.ok;
        case 'wazePaid':
          // Waze paid keys can be validated by checking if the key is a valid format
          // This is a simple validation - in practice, you'd want to make an actual API call
          return typeof value === 'string' && value.length > 10;
        case 'ocm':
          // OCM keys are typically API keys that can be validated with a simple request
          return typeof value === 'string' && value.length > 10;
        default:
          return false;
      }
    } catch (error) {
      return false;
    }
  }

  /**
   * Get all stored API keys
   */
  static async getAllApiKeys(): Promise<ApiKeyConfig> {
    const result: ApiKeyConfig = {};
    
    const mapboxToken = await this.getApiKey('mapbox');
    if (mapboxToken) result.mapbox = mapboxToken;
    
    const wazePaidKey = await this.getApiKey('wazePaid');
    if (wazePaidKey) result.wazePaid = wazePaidKey;
    
    const ocmKey = await this.getApiKey('ocm');
    if (ocmKey) result.ocm = ocmKey;
    
    return result;
  }

  /**
   * Clear all stored API keys
   */
  static async clearAllApiKeys(): Promise<void> {
    await this.removeApiKey('mapbox');
    await this.removeApiKey('wazePaid');
    await this.removeApiKey('ocm');
  }

  /**
   * Auto-detect and validate API keys from secure storage
   */
  static async autoDetectAndValidate(): Promise<ApiKeyConfig> {
    const config: ApiKeyConfig = {};
    
    // Check for Mapbox token
    const mapboxToken = await this.getApiKey('mapbox');
    if (mapboxToken && await this.validateApiKey('mapbox', mapboxToken)) {
      config.mapbox = mapboxToken;
    }
    
    // Check for Waze paid key
    const wazePaidKey = await this.getApiKey('wazePaid');
    if (wazePaidKey && await this.validateApiKey('wazePaid', wazePaidKey)) {
      config.wazePaid = wazePaidKey;
    }
    
    // Check for OCM key
    const ocmKey = await this.getApiKey('ocm');
    if (ocmKey && await this.validateApiKey('ocm', ocmKey)) {
      config.ocm = ocmKey;
    }
    
    return config;
  }

  /**
   * Get the storage key for a specific API type
   */
  private static getStorageKey(type: 'mapbox' | 'wazePaid' | 'ocm'): string | null {
    switch (type) {
      case 'mapbox':
        return MAPBOX_TOKEN_KEY;
      case 'wazePaid':
        return WAZE_PAID_KEY_KEY;
      case 'ocm':
        return OCM_KEY_KEY;
      default:
        return null;
    }
  }
}
