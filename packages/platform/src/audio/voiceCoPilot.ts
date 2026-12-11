import { platform } from '../impl';
import type { AudioService } from '../contracts';

/**
 * Hybrid audio engine for voice co-pilot feature that supports:
 * - Pre-generated bilingual (.m4a AAC) alert clips from manifest
 * - Instant zero-latency playback of static alerts
 * - Fallback to native OS/Web Speech TTS for dynamic strings (street names, custom friend names)
 * - Language selection (EN/FR)
 */
export class VoiceCoPilotAudioEngine {
  private readonly manifest: Record<string, Record<string, string>>;
  private readonly audioService: AudioService;
  private currentLanguage: 'en' | 'fr' = 'en';

  constructor() {
    // Load the manifest
    const manifestJson = require('../../../../assets/voice-pack/manifest.json');
    this.manifest = manifestJson.languages;
    
    // Get platform audio service
    this.audioService = platform.audio;
  }

  /**
   * Set the current language for audio playback
   */
  setLanguage(lang: 'en' | 'fr'): void {
    this.currentLanguage = lang;
  }

  /**
   * Play a static pre-recorded alert clip by name
   * @param clipName - Name of the clip to play (from manifest)
   * @param opts - Audio options
   */
  async playStaticClip(clipName: string, opts?: { duckUnderVoice?: boolean; volume?: number; rate?: number }): Promise<void> {
    const languageClips = this.manifest[this.currentLanguage];
    
    if (!languageClips || !languageClips[clipName]) {
      console.warn(`Static clip "${clipName}" not found for language "${this.currentLanguage}"`);
      return;
    }

    const uri = languageClips[clipName];
    await this.audioService.playClip(uri, {
      duckUnderVoice: opts?.duckUnderVoice ?? true,
      volume: opts?.volume,
      rate: opts?.rate,
      once: true
    });
  }

  /**
   * Speak dynamic text using TTS fallback
   * @param text - Text to speak
   * @param lang - Language to use (defaults to current language)
   */
  async speakDynamic(text: string, lang?: 'en' | 'fr'): Promise<void> {
    const language = lang || this.currentLanguage;
    await this.audioService.speak(text, language);
  }

  /**
   * Speak multiple dynamic segments using TTS fallback
   * @param segments - Array of text segments with their languages
   */
  async speakDynamicSegments(segments: { text: string; lang: 'en' | 'fr' }[]): Promise<void> {
    await this.audioService.speakSegments(segments);
  }

  /**
   * Check if a static clip exists for the current language
   */
  hasStaticClip(clipName: string): boolean {
    const languageClips = this.manifest[this.currentLanguage];
    return languageClips && languageClips[clipName] !== undefined;
  }

  /**
   * Get available clips for current language
   */
  getAvailableClips(): string[] {
    const languageClips = this.manifest[this.currentLanguage];
    return languageClips ? Object.keys(languageClips) : [];
  }
}