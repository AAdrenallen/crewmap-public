# Voice Co-Pilot Audio Engine

A hybrid audio engine that supports both static pre-recorded clips and dynamic TTS fallback for voice co-pilot features.

## Features

- **Static clips**: Play instant zero-latency `.m4a` clips from the manifest
- **Dynamic TTS**: Fall back to native OS/Web Speech TTS for dynamic strings (street names, custom friend names)
- **Language support**: Select between EN/FR languages
- **Hybrid approach**: Combines best of both worlds for optimal performance and flexibility

## Usage Examples

### Basic Usage

```typescript
import { VoiceCoPilotAudioEngine } from '@crewmap/platform';

const audioEngine = new VoiceCoPilotAudioEngine();

// Set language
audioEngine.setLanguage('en'); // or 'fr'

// Play static alert clip
await audioEngine.playStaticClip('hazard_pothole');

// Speak dynamic text (falls back to TTS)
await audioEngine.speakDynamic('Turn left on Main Street');
```

### Advanced Usage

```typescript
// Play with custom options
await audioEngine.playStaticClip('convoy_lead_stopped', {
  duckUnderVoice: false,
  volume: 0.8,
  rate: 1.2
});

// Speak multiple segments with different languages
await audioEngine.speakDynamicSegments([
  { text: 'You are approaching', lang: 'en' },
  { text: 'Main Street', lang: 'en' },
  { text: 'at the next turn', lang: 'en' }
]);
```

## Static Clip Manifest

The engine uses clips from `assets/voice-pack/manifest.json` which contains:
- English clips in `assets/voice-pack/en/`
- French clips in `assets/voice-pack/fr/`

Available clip names include:
- hazard_black_ice
- hazard_pothole  
- hazard_stalled
- hazard_emergency
- hazard_weather
- hazard_border
- hazard_speed_trap
- convoy_lead_stopped
- convoy_member_behind
- convoy_rejoined
- convoy_pitstop
- convoy_ghost_on
- offline_mode
- dashcam_paused_thermal
- place_arrived
- nav_next_light

## Implementation Details

The engine automatically:
1. Loads the manifest at initialization
2. Selects clips based on current language setting
3. Falls back to system TTS for dynamic content
4. Handles audio ducking and volume control appropriately