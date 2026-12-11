import { androidKeys } from './android';
import type { SecureKeyStore } from '../contracts';

// Export the platform-specific secure key store implementation
export const platformKeys: SecureKeyStore = 
  Platform.os === 'android' ? androidKeys : {
    get: async (key: string) => null,
    set: async (key: string, value: string) => {},
    remove: async (key: string) => {}
  };

// Export the BYOK service
export * from './byok';
