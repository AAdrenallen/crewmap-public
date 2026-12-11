/**
 * Lightweight deterministic 2D Kalman filter for motion state estimation
 * 
 * This implementation provides a simplified Kalman filter for GPS position tracking
 * that works well in mobile environments with noisy GPS data.
 */
export class KalmanFilter {
  private _x: number; // Position x
  private _y: number; // Position y  
  private _vx: number; // Velocity x
  private _vy: number; // Velocity y
  private _P: number[][]; // Error covariance matrix
  private _Q: number[][]; // Process noise covariance
  private _R: number; // Measurement noise covariance
  
  constructor(initialX: number, initialY: number) {
    this._x = initialX;
    this._y = initialY;
    this._vx = 0;
    this._vy = 0;
    this._P = [
      [1, 0, 0, 0],
      [0, 1, 0, 0],
      [0, 0, 1, 0],
      [0, 0, 0, 1]
    ];
    this._Q = [
      [0.1, 0, 0, 0],
      [0, 0.1, 0, 0],
      [0, 0, 0.01, 0],
      [0, 0, 0, 0.01]
    ];
    this._R = 1.0;
  }
  
  /**
   * Predict next state based on motion model
   */
  predict(dt: number) {
    // Simple constant velocity model
    this._x += this._vx * dt;
    this._y += this._vy * dt;
    
    // Update error covariance
    const F = [
      [1, 0, dt, 0],
      [0, 1, 0, dt],
      [0, 0, 1, 0],
      [0, 0, 0, 1]
    ];
    
    const FP = this.matrixMultiply(F, this._P);
    const PFT = this.matrixTranspose(FP);
    this._P = this.matrixAdd(FP, PFT);
    
    // Add process noise
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
        if (i === j) {
          this._P[i][j] += this._Q[i][j];
        }
      }
    }
  }
  
  /**
   * Update state with measurement
   */
  update(measurementX: number, measurementY: number) {
    // Measurement matrix H
    const H = [
      [1, 0, 0, 0],
      [0, 1, 0, 0]
    ];
    
    // Innovation (residual)
    const y = [
      [measurementX - this._x],
      [measurementY - this._y]
    ];
    
    // Innovation covariance
    const S = this.matrixMultiply(H, this._P);
    const ST = this.matrixTranspose(S);
    const innovationCov = this.matrixAdd(S, ST);
    
    // Add measurement noise
    innovationCov[0][0] += this._R;
    innovationCov[1][1] += this._R;
    
    // Kalman gain
    const K = this.matrixMultiply(this._P, H);
    const KInv = this.matrixInvert(innovationCov);
    const kalmanGain = this.matrixMultiply(K, KInv);
    
    // Update state estimate
    const update = this.matrixMultiply(kalmanGain, y);
    this._x += update[0][0];
    this._y += update[1][0];
    
    // Update error covariance
    const I = [
      [1, 0, 0, 0],
      [0, 1, 0, 0],
      [0, 0, 1, 0],
      [0, 0, 0, 1]
    ];
    
    const KH = this.matrixMultiply(kalmanGain, H);
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
        I[i][j] -= KH[i][j];
      }
    }
    
    this._P = this.matrixMultiply(I, this._P);
  }
  
  /**
   * Helper methods for matrix operations
   */
  private matrixMultiply(a: number[][], b: number[][]): number[][] {
    const result: number[][] = [];
    for (let i = 0; i < a.length; i++) {
      result[i] = [];
      for (let j = 0; j < b[0].length; j++) {
        let sum = 0;
        for (let k = 0; k < a[0].length; k++) {
          sum += a[i][k] * b[k][j];
        }
        result[i][j] = sum;
      }
    }
    return result;
  }
  
  private matrixTranspose(a: number[][]): number[][] {
    const result: number[][] = [];
    for (let i = 0; i < a[0].length; i++) {
      result[i] = [];
      for (let j = 0; j < a.length; j++) {
        result[i][j] = a[j][i];
      }
    }
    return result;
  }
  
  private matrixAdd(a: number[][], b: number[][]): number[][] {
    const result: number[][] = [];
    for (let i = 0; i < a.length; i++) {
      result[i] = [];
      for (let j = 0; j < a[0].length; j++) {
        result[i][j] = a[i][j] + b[i][j];
      }
    }
    return result;
  }
  
  private matrixInvert(matrix: number[][]): number[][] {
    // Simple 4x4 matrix inversion
    const det = this.determinant4x4(matrix);
    if (Math.abs(det) < 1e-10) {
      // Return identity matrix if determinant is zero
      return [
        [1, 0, 0, 0],
        [0, 1, 0, 0],
        [0, 0, 1, 0],
        [0, 0, 0, 1]
      ];
    }
    
    const inv: number[][] = [];
    for (let i = 0; i < 4; i++) {
      inv[i] = [];
      for (let j = 0; j < 4; j++) {
        inv[i][j] = this.cofactor(matrix, i, j) / det;
      }
    }
    
    // Transpose to get the inverse
    return this.matrixTranspose(inv);
  }
  
  private determinant4x4(matrix: number[][]): number {
    // Calculate determinant of a 4x4 matrix
    let det = 0;
    for (let i = 0; i < 4; i++) {
      const sign = i % 2 === 0 ? 1 : -1;
      det += sign * matrix[0][i] * this.minor(matrix, 0, i);
    }
    return det;
  }
  
  private minor(matrix: number[][], row: number, col: number): number {
    const temp: number[][] = [];
    let i = 0;
    for (let r = 0; r < 4; r++) {
      if (r === row) continue;
      temp[i] = [];
      let j = 0;
      for (let c = 0; c < 4; c++) {
        if (c === col) continue;
        temp[i][j] = matrix[r][c];
        j++;
      }
      i++;
    }
    return this.determinant3x3(temp);
  }
  
  private determinant3x3(matrix: number[][]): number {
    // Calculate determinant of a 3x3 matrix
    return matrix[0][0] * (matrix[1][1] * matrix[2][2] - matrix[1][2] * matrix[2][1]) -
           matrix[0][1] * (matrix[1][0] * matrix[2][2] - matrix[1][2] * matrix[2][0]) +
           matrix[0][2] * (matrix[1][0] * matrix[2][1] - matrix[1][1] * matrix[2][0]);
  }
  
  private cofactor(matrix: number[][], row: number, col: number): number {
    const sign = (row + col) % 2 === 0 ? 1 : -1;
    return sign * this.minor(matrix, row, col);
  }
  
  /**
   * Get current position
   */
  get position(): [number, number] {
    return [this._x, this._y];
  }
}