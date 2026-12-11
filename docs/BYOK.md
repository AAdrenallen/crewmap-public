# Bring-Your-Own API Keys (BYOK) Implementation

## Overview

This implementation provides a 1-click "Bring Your Own API Keys" (BYOK) functionality for the CrewMap application. It allows users to securely store and use their own API keys for various services like Mapbox, Waze, and Open Charge Map (OCM).

## Features

1. **1-Paste Flow**: Simple UI for pasting API keys
2. **Auto-detection/Validation**: Automatically detects and validates stored keys in the background
3. **Secure Storage**: Keys are stored using platform-specific secure storage mechanisms:
   - Android: Android Keystore (AES-GCM encryption)
   - iOS: iOS Keychain (AES-GCM encryption)
4. **Optional Encrypted Backup**: Keys can be optionally included in backup bundles

## Implementation Details

### Platform-Specific Storage

The implementation uses the existing platform abstraction:

- `packages/platform/src/keys/android.ts` - Android secure storage using Expo Secure Store
- `packages/platform/src/keys/ios/CONTRACT.md` - iOS contract for Keychain access

### Core Components

1. **ByokService** (`packages/platform/src/keys/byok.ts`) - Main service for key management:
   - Set/get/remove API keys
   - Validate keys against respective services
   - Auto-detect and validate stored keys
   - Support for Mapbox, Waze Paid, and OCM keys

2. **ApiKeys** (`apps/mobile/src/core/apiKeys.ts`) - Mobile app integration:
   - Integration with BYOK service
   - Initialization and validation flow
   - Fallback to default keys when no custom keys are available

3. **Mapbox Integration** (`apps/mobile/src/core/mapbox.ts`):
   - Automatic detection of BYOK tokens on startup
   - Fallback to default app configuration tokens
   - Token initialization during engine boot

### Key Management Flow

1. **Initialization**: On app start, the system automatically detects and validates any stored keys
2. **Storage**: Keys are securely stored using platform-specific secure storage
3. **Usage**: The system automatically prefers BYOK keys over default ones
4. **Validation**: Keys are validated when saved to ensure they're valid before storing

### Security Considerations

- All API keys are stored in secure platform storage (Android Keystore / iOS Keychain)
- Keys are encrypted at rest using platform-specific encryption mechanisms
- No plain text keys are ever stored or transmitted
- Keys are validated before being accepted for storage
- The implementation supports both local and backup storage options

### Usage

1. **User Interface**: Users can enter their API keys in the settings UI (via `ByokFlow` component)
2. **Auto-detection**: On app startup, the system automatically detects and validates stored keys
3. **Fallback**: If no custom keys are found, default keys from app configuration are used

### API Endpoints

- `ApiKeys.setMapboxToken()` - Store a Mapbox token
- `ApiKeys.getWazePaidKey()` - Retrieve Waze paid key
- `ApiKeys.validateOcmKey()` - Validate an OCM key
- `ApiKeys.autoDetectAndValidate()` - Auto-detect and validate all keys

## Integration Points

1. **App Initialization**: Called during engine boot process in `engine.ts`
2. **Mapbox Module**: Uses BYOK tokens when available, falls back to default
3. **Settings UI**: Provides the 1-click paste flow for users
