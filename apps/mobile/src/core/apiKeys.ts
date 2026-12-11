import { ByokService } from '@crewmap/platform/keys';

/**
 * API Keys management for the mobile application
 * Integrates with the BYOK (Bring-Your-Own) functionality
 */

export class ApiKeys {
  /**
   * Initialize the API keys system
   */
  static async init(): Promise<void> {
    // Auto-detect and validate existing keys on app startup
    await this.autoDetectAndValidate();
  }

  /**
   * Set a Mapbox API key
   */
  static async setMapboxToken(token: string): Promise<void> {
    await ByokService.setApiKey('mapbox', token);
  }

  /**
   * Get the current Mapbox API key
   */
  static async getMapboxToken(): Promise<string | null> {
    return await ByokService.getApiKey('mapbox');
  }

  /**
   * Remove the Mapbox API key
   */
  static async removeMapboxToken(): Promise<void> {
    await ByokService.removeApiKey('mapbox');
  }

  /**
   * Set a Waze paid API key
   */
  static async setWazePaidKey(key: string): Promise<void> {
    await ByokService.setApiKey('wazePaid', key);
  }

  /**
   * Get the current Waze paid API key
   */
  static async getWazePaidKey(): Promise<string | null> {
    return await ByokService.getApiKey('wazePaid');
  }

  /**
   * Remove the Waze paid API key
   */
  static async removeWazePaidKey(): Promise<void> {
    await ByokService.removeApiKey('wazePaid');
  }

  /**
   * Set an OCM API key
   */
  static async setOcmKey(key: string): Promise<void> {
    await ByokService.setApiKey('ocm', key);
  }

  /**
   * Get the current OCM API key
   */
  static async getOcmKey(): Promise<string | null> {
    return await ByokService.getApiKey('ocm');
  }

  /**
   * Remove the OCM API key
   */
  static async removeOcmKey(): Promise<void> {
    await ByokService.removeApiKey('ocm');
  }

  /**
   * Auto-detect and validate API keys from secure storage
   */
  static async autoDetectAndValidate(): Promise<void> {
    // This will be called during app initialization
    try {
      const config = await ByokService.autoDetectAndValidate();
      // In a real implementation, we'd update the application state with detected keys
      console.log('Detected API keys:', config);
    } catch (error) {
      console.error('Error auto-detecting API keys:', error);
    }
  }

  /**
   * Validate if a Mapbox token is valid
   */
  static async validateMapboxToken(token: string): Promise<boolean> {
    return await ByokService.validateApiKey('mapbox', token);
  }

  /**
   * Validate if a Waze paid key is valid
   */
  static async validateWazePaidKey(key: string): Promise<boolean> {
    return await ByokService.validateApiKey('wazePaid', key);
  }

  /**
   * Validate if an OCM key is valid
   */
  static async validateOcmKey(key: string): Promise<boolean> {
    return await ByokService.validateApiKey('ocm', key);
  }

  /**
   * Get all stored API keys
   */
  static async getAllApiKeys(): Promise<import('@crewmap/platform/keys').ApiKeyConfig> {
    return await ByokService.getAllApiKeys();
  }
}
