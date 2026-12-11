/**
 * Motion state classifier with optional ML component
 */
import { KalmanFilter } from './kalmanFilter';
import { battery, onBattery } from '../power';

export type MotionState = 'stationary' | 'walking' | 'driving';

export class MotionClassifier {
  private kalmanFilter: KalmanFilter;
  private lastPosition: [number, number] | null = null;
  private lastTime: number | null = null;
  private isMLModelLoaded: boolean = false;
  private mlModel: any = null; // Placeholder for ONNX model
  private batteryLevel: number = 100;
  private ultraBatterySaverEnabled: boolean = false;

  constructor() {
    this.kalmanFilter = new KalmanFilter(0, 0);
    
    // Monitor battery level changes
    onBattery((b) => {
      this.batteryLevel = b.level;
      this.ultraBatterySaverEnabled = b.level < 20 || this.isUltraBatterySaver();
    });
  }

  /**
   * Process a new GPS position update
   */
  processPosition(lat: number, lng: number, timestamp: number): MotionState {
    // Update Kalman filter with new position
    this.kalmanFilter.update(lat, lng);
    
    // Calculate speed if we have previous position
    let speed = 0;
    if (this.lastPosition && this.lastTime) {
      const dt = (timestamp - this.lastTime) / 1000; // seconds
      if (dt > 0) {
        const [lastLat, lastLng] = this.lastPosition;
        const distance = this.calculateDistance(lastLat, lastLng, lat, lng);
        speed = distance / dt; // m/s
      }
    }

    this.lastPosition = [lat, lng];
    this.lastTime = timestamp;

    // Determine motion state based on speed and other factors
    let state: MotionState = 'stationary';
    
    if (speed > 1.5) {
      state = 'driving';
    } else if (speed > 0.2) {
      state = 'walking';
    }

    // Apply additional filtering to reject false spikes from trains/tunnels
    if (this.shouldRejectSpikes()) {
      state = 'stationary';
    }

    return state;
  }

  /**
   * Trigger ML model evaluation for ambiguous speed/drift anomalies
   */
  async evaluateAnomaly(lat: number, lng: number, speed: number, timestamp: number): Promise<boolean> {
    // Only evaluate if battery is sufficient and not in ultra battery saver mode
    if (this.batteryLevel < 20 || this.ultraBatterySaverEnabled) {
      return false;
    }

    // Load ML model if needed
    if (!this.isMLModelLoaded) {
      await this.loadMLModel();
    }

    // If we have a model loaded, evaluate the anomaly
    if (this.mlModel) {
      // This is a placeholder - actual implementation would use ONNX runtime
      return await this.evaluateWithMLModel(lat, lng, speed, timestamp);
    }

    // Default to no anomaly detection if no model available
    return false;
  }

  /**
   * Evaluate using the loaded ML model (placeholder)
   */
  private async evaluateWithMLModel(lat: number, lng: number, speed: number, timestamp: number): Promise<boolean> {
    // In a real implementation this would use ONNX runtime to run the tiny classifier
    // This is just a placeholder that returns false for now
    return false;
  }

  /**
   * Load the tiny ML model (placeholder)
   */
  private async loadMLModel(): Promise<void> {
    // In a real implementation, this would load an ONNX model with <100KB footprint
    // This is just a placeholder that sets the flag to indicate it's loaded
    this.isMLModelLoaded = true;
  }

  /**
   * Check if ultra battery saver mode is enabled
   */
  private isUltraBatterySaver(): boolean {
    // Placeholder - in reality this would check for ultra battery saver settings
    return false;
  }

  /**
   * Calculate distance between two GPS coordinates (Haversine formula)
   */
  private calculateDistance(lat1: number, lng1: number, lat2: number, lng2: number): number {
    const R = 6371e3; // Earth radius in meters
    const φ1 = this.toRadians(lat1);
    const φ2 = this.toRadians(lat2);
    const Δφ = this.toRadians(lat2 - lat1);
    const Δλ = this.toRadians(lng2 - lng1);

    const a = Math.sin(Δφ/2) * Math.sin(Δφ/2) +
              Math.cos(φ1) * Math.cos(φ2) *
              Math.sin(Δλ/2) * Math.sin(Δλ/2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));

    return R * c;
  }

  private toRadians(degrees: number): number {
    return degrees * (Math.PI / 180);
  }

  /**
   * Should reject spikes from trains/tunnels/urban canyon?
   */
  private shouldRejectSpikes(): boolean {
    // Placeholder - in reality this would implement logic to detect
    // false speed spikes from trains, tunnels, or urban canyons
    return false;
  }
}