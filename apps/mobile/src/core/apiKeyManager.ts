import { useState, useEffect } from 'react';
import { ProfileBackup } from './profileBackup';

export interface ApiKeyStatus {
  type: 'waze' | 'ocm' | null;
  valid: boolean;
  error?: string;
}

export function useApiKeyManager() {
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [statuses, setStatuses] = useState<Record<string, ApiKeyStatus>>({});

  useEffect(() => {
    // Load saved keys on mount
    loadSavedKeys();
  }, []);

  const loadSavedKeys = async () => {
    try {
      // This would load from secure storage
      // For now we'll simulate with mock data
      const mockWazeKey = await ProfileBackup.getApiKey('waze_api_key');
      const mockOcmKey = await ProfileBackup.getApiKey('ocm_api_key');
      
      if (mockWazeKey) {
        setKeys(prev => ({ ...prev, 'waze': mockWazeKey }));
      }
      if (mockOcmKey) {
        setKeys(prev => ({ ...prev, 'ocm': mockOcmKey }));
      }
    } catch (error) {
      console.error('Failed to load API keys:', error);
    }
  };

  const validateApiKey = async (key: string): Promise<ApiKeyStatus> => {
    // Simulate validation - in real app this would make actual API calls
    if (!key) {
      return { type: null, valid: false, error: 'Key is required' };
    }

    // Simple validation for demo purposes
    if (key.length < 10) {
      return { type: null, valid: false, error: 'Invalid key format' };
    }

    // Determine key type based on length/format
    let type: 'waze' | 'ocm' | null = null;
    
    // This is simplified - real implementation would be more complex
    if (key.includes('waze') || key.length === 32) {
      type = 'waze';
    } else if (key.includes('ocm') || key.length === 40) {
      type = 'ocm';
    }

    // In a real implementation, we'd make actual API calls to validate
    return { 
      type, 
      valid: true,
      error: undefined
    };
  };

  const addApiKey = async (keyName: string, apiKey: string): Promise<boolean> => {
    try {
      const status = await validateApiKey(apiKey);
      
      if (!status.valid) {
        throw new Error(status.error || 'Invalid API key');
      }

      // Store the key securely
      await ProfileBackup.storeApiKey(keyName, apiKey);
      
      // Update local state
      setKeys(prev => ({ ...prev, [keyName]: apiKey }));
      setStatuses(prev => ({ ...prev, [keyName]: status }));
      
      return true;
    } catch (error) {
      console.error('Failed to add API key:', error);
      setStatuses(prev => ({ 
        ...prev, 
        [keyName]: { type: null, valid: false, error: (error as Error).message } 
      }));
      return false;
    }
  };

  const removeApiKey = async (keyName: string): Promise<void> => {
    try {
      // Remove from secure storage
      await SecureStore.deleteItemAsync(keyName);
      
      // Update local state
      setKeys(prev => {
        const newKeys = { ...prev };
        delete newKeys[keyName];
        return newKeys;
      });
      setStatuses(prev => {
        const newStatuses = { ...prev };
        delete newStatuses[keyName];
        return newStatuses;
      });
    } catch (error) {
      console.error('Failed to remove API key:', error);
    }
  };

  const getApiKeyStatus = (keyName: string): ApiKeyStatus | null => {
    return statuses[keyName] || null;
  };

  return {
    keys,
    statuses,
    addApiKey,
    removeApiKey,
    getApiKeyStatus
  };
}