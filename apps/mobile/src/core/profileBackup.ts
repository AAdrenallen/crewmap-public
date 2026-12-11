import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { compress, decompress } from 'gzip-js';
import { useApp } from './store';

// Backup/restore functionality for CrewMap profiles
export class ProfileBackup {
  static async backupProfile(): Promise<boolean> {
    try {
      const { me, settings } = useApp.getState();
      
      if (!me) return false;
      
      // Create a compact profile payload
      const compactProfile = {
        deviceId: me.deviceId,
        name: me.name,
        avatar: me.avatar,
        car: me.car,
        // Only include essential settings for backup
        settings: {
          ghost: settings.ghost,
          batteryHeartbeat: settings.batteryHeartbeat,
          lang: settings.lang,
          transport: settings.transport,
          hazardAlerts: settings.hazardAlerts,
          mapTheme: settings.mapTheme,
          mapCustomLevel: settings.mapCustomLevel,
          mapCustomTone: settings.mapCustomTone,
          routines: settings.routines,
          voice: settings.voice,
          checkInWaitMin: settings.checkInWaitMin,
          crashCrewAlert: settings.crashCrewAlert,
          smsFallback: settings.smsFallback,
          emergencyPhone: settings.emergencyPhone,
          backupDestination: settings.backupDestination,
          encryptApiKeys: settings.encryptApiKeys
        }
      };

      // Compress the profile data
      const json = JSON.stringify(compactProfile);
      const compressed = compress(json);
      
      // Store in secure location based on platform
      if (Platform.OS === 'ios') {
        await this.backupToiCloud(compressed);
      } else {
        await this.backupToGoogleDrive(compressed);
      }
      
      return true;
    } catch (error) {
      console.error('Backup failed:', error);
      return false;
    }
  }

  static async restoreProfile(): Promise<boolean> {
    try {
      let compressedData: Uint8Array;
      
      if (Platform.OS === 'ios') {
        compressedData = await this.restoreFromiCloud();
      } else {
        compressedData = await this.restoreFromGoogleDrive();
      }
      
      if (!compressedData) return false;
      
      // Decompress the data
      const decompressed = decompress(compressedData);
      const json = new TextDecoder().decode(decompressed);
      const profile = JSON.parse(json);
      
      // Update app state with restored profile
      const { set } = useApp.getState();
      set({
        me: {
          ...profile,
          deviceId: profile.deviceId || 'unknown-device'
        },
        settings: {
          ...useApp.getState().settings,
          ...profile.settings
        }
      });
      
      return true;
    } catch (error) {
      console.error('Restore failed:', error);
      return false;
    }
  }

  static async backupToGoogleDrive(data: Uint8Array): Promise<void> {
    // This would integrate with Google Drive API
    // For now, we'll store in local filesystem as a placeholder
    const fileUri = FileSystem.documentDirectory + 'crewmap-backup.gz';
    await FileSystem.writeAsStringAsync(fileUri, data, { encoding: FileSystem.EncodingType.Base64 });
  }

  static async restoreFromGoogleDrive(): Promise<Uint8Array | null> {
    // This would integrate with Google Drive API
    const fileUri = FileSystem.documentDirectory + 'crewmap-backup.gz';
    
    try {
      const content = await FileSystem.readAsStringAsync(fileUri, { encoding: FileSystem.EncodingType.Base64 });
      return new Uint8Array(atob(content).split('').map(c => c.charCodeAt(0)));
    } catch (error) {
      console.error('Failed to read backup from Google Drive:', error);
      return null;
    }
  }

  static async backupToiCloud(data: Uint8Array): Promise<void> {
    // This would integrate with iCloud API
    // For now, we'll store in local filesystem as a placeholder
    const fileUri = FileSystem.documentDirectory + 'crewmap-backup-icloud.gz';
    await FileSystem.writeAsStringAsync(fileUri, data, { encoding: FileSystem.EncodingType.Base64 });
  }

  static async restoreFromiCloud(): Promise<Uint8Array | null> {
    // This would integrate with iCloud API
    const fileUri = FileSystem.documentDirectory + 'crewmap-backup-icloud.gz';
    
    try {
      const content = await FileSystem.readAsStringAsync(fileUri, { encoding: FileSystem.EncodingType.Base64 });
      return new Uint8Array(atob(content).split('').map(c => c.charCodeAt(0)));
    } catch (error) {
      console.error('Failed to read backup from iCloud:', error);
      return null;
    }
  }

  static async storeApiKey(keyName: string, apiKey: string): Promise<void> {
    // Store API key securely
    await SecureStore.setItemAsync(keyName, apiKey);
  }

  static async getApiKey(keyName: string): Promise<string | null> {
    // Retrieve API key securely
    return await SecureStore.getItemAsync(keyName);
  }
}