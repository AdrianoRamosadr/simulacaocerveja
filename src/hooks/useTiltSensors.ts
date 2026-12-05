import { useCallback, useEffect, useRef, useState } from 'react';
import { SensorStatus } from '../types/beer';

interface UseTiltSensorsOptions {
  enabled: boolean;
  onShake: () => void;
}

interface OrientationEventWithPermission extends DeviceOrientationEvent {
  requestPermission?: () => Promise<'granted' | 'denied'>;
}

interface MotionEventWithPermission extends DeviceMotionEvent {
  requestPermission?: () => Promise<'granted' | 'denied'>;
}

function detectInitialIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

function shortestAngleDiff(target: number, current: number): number {
  let diff = ((target - current + 540) % 360) - 180;
  if (diff < -180) diff += 360;
  return diff;
}

export function useTiltSensors({ enabled, onShake }: UseTiltSensorsOptions) {
  const [status, setStatus] = useState<SensorStatus>('idle');
  const [sensorTiltDeg, setSensorTiltDeg] = useState(0);
  const [sensorPitchDrink, setSensorPitchDrink] = useState(0);
  const [sensorSloshAccel, setSensorSloshAccel] = useState(0);
  const [hasLiveOrientation, setHasLiveOrientation] = useState(false);

  // Polarity: +1 = iOS (gravity direct), -1 = Android/W3C (reaction force upward)
  const polarityRef = useRef<number>(detectInitialIOS() ? 1 : -1);
  const hasMotionGravityRef = useRef(false);

  const zeroAngleRef = useRef(0);
  const zeroBetaRef = useRef(65);
  const zeroGzRef = useRef(0);
  const hasCalibratedMotionRef = useRef(false);
  const hasCalibratedOrientRef = useRef(false);

  const lastAngleRawRef = useRef(0);
  const lastBetaRef = useRef(65);
  const lastGzRef = useRef(0);

  const smoothAngleRef = useRef(0);
  const smoothPitchRef = useRef(0);
  const smoothGxRef = useRef(0);
  const smoothGyRef = useRef(9.81);

  const lastShakeTimeRef = useRef(0);
  const onShakeRef = useRef(onShake);
  onShakeRef.current = onShake;

  const attachListeners = useCallback(() => {
    const handleMotion = (e: DeviceMotionEvent) => {
      const gAcc = e.accelerationIncludingGravity;
      if (gAcc && (gAcc.x !== null || gAcc.y !== null || gAcc.z !== null)) {
        hasMotionGravityRef.current = true;
        setHasLiveOrientation(true);

        const ax = gAcc.x ?? 0;
        const ay = gAcc.y ?? 0;
        const az = gAcc.z ?? 0;

        // Auto-correct polarity if orientation says phone is upright (beta 25..140)
        if (lastBetaRef.current > 25 && lastBetaRef.current < 140) {
          const testGy = -ay * polarityRef.current;
          if (testGy < -3.5) {
            polarityRef.current = -polarityRef.current;
          }
        }

        const p = polarityRef.current;
        const rawGx = ax * p;
        const rawGy = -ay * p;
        const rawGz = az * p;

        // Exponential low-pass filter on gravity vector for silky movement
        smoothGxRef.current += (rawGx - smoothGxRef.current) * 0.24;
        smoothGyRef.current += (rawGy - smoothGyRef.current) * 0.24;

        // High-pass lateral slosh impulse from hand movement
        const lateralJolt = rawGx - smoothGxRef.current;
        setSensorSloshAccel(Math.max(-25, Math.min(25, lateralJolt * 2.2)));

        const inPlaneMag = Math.hypot(smoothGxRef.current, smoothGyRef.current);
        if (inPlaneMag > 1.6) {
          const rawAngle = (Math.atan2(smoothGxRef.current, smoothGyRef.current) * 180) / Math.PI;
          lastAngleRawRef.current = rawAngle;

          if (!hasCalibratedMotionRef.current) {
            hasCalibratedMotionRef.current = true;
            // Only absorb small resting tilt (up to +/-15 deg) so sideways tilts still feel natural
            zeroAngleRef.current = Math.max(-15, Math.min(15, rawAngle));
            zeroGzRef.current = rawGz;
          }

          const relativeAngle = shortestAngleDiff(rawAngle, zeroAngleRef.current);
          const diff = shortestAngleDiff(relativeAngle, smoothAngleRef.current);
          smoothAngleRef.current += diff * 0.3;
          setSensorTiltDeg(smoothAngleRef.current);
        }

        lastGzRef.current = rawGz;
        // Detect tipping backward/forward toward mouth via Z-axis gravity shift
        // When upright, inPlaneMag ~9.5 and gz near zeroGzRef; when tipped toward mouth or flat, |gz - zeroGz| grows
        const gzShift = Math.abs(rawGz - zeroGzRef.current);
        let rawPitch = 0;
        if (gzShift > 3.2 && inPlaneMag < 8.8) {
          rawPitch = Math.min(1, (gzShift - 3.2) / 5.2);
        }
        smoothPitchRef.current += (rawPitch - smoothPitchRef.current) * 0.18;
        setSensorPitchDrink(smoothPitchRef.current);
      }

      // Shake detection
      const linAcc = e.acceleration || e.accelerationIncludingGravity;
      if (linAcc) {
        const mag = Math.hypot(linAcc.x ?? 0, linAcc.y ?? 0, linAcc.z ?? 0);
        const threshold = e.acceleration ? 13 : 22;
        const now = performance.now();
        if (mag > threshold && now - lastShakeTimeRef.current > 900) {
          lastShakeTimeRef.current = now;
          onShakeRef.current();
        }
      }
    };

    const handleOrientation = (e: DeviceOrientationEvent) => {
      if (e.gamma === null && e.beta === null) return;
      setHasLiveOrientation(true);

      const rawGamma = e.gamma ?? 0;
      const rawBeta = e.beta ?? 65;
      lastBetaRef.current = rawBeta;

      if (!hasCalibratedOrientRef.current) {
        hasCalibratedOrientRef.current = true;
        zeroBetaRef.current = Math.max(35, Math.min(85, rawBeta));
      }

      // Fallback to orientation angles only if DeviceMotion gravity is unavailable
      if (!hasMotionGravityRef.current) {
        let targetTilt = Math.max(-110, Math.min(110, rawGamma));
        if (rawBeta < -15 || rawBeta > 135) {
          const sign = targetTilt >= 0 ? 1 : -1;
          targetTilt = sign * Math.max(Math.abs(targetTilt), 88);
        }
        smoothAngleRef.current += (targetTilt - smoothAngleRef.current) * 0.22;
        setSensorTiltDeg(smoothAngleRef.current);

        let rawPitch = 0;
        const backwardThreshold = Math.max(18, zeroBetaRef.current - 24);
        if (rawBeta > 92) {
          rawPitch = Math.min(1, (rawBeta - 92) / 36);
        } else if (rawBeta < backwardThreshold && rawBeta > -65) {
          rawPitch = Math.min(1, (backwardThreshold - rawBeta) / 30);
        }
        smoothPitchRef.current += (rawPitch - smoothPitchRef.current) * 0.18;
        setSensorPitchDrink(smoothPitchRef.current);
      }
    };

    window.addEventListener('devicemotion', handleMotion);
    window.addEventListener('deviceorientation', handleOrientation);

    return () => {
      window.removeEventListener('devicemotion', handleMotion);
      window.removeEventListener('deviceorientation', handleOrientation);
    };
  }, []);

  const calibrate = useCallback(() => {
    hasCalibratedMotionRef.current = true;
    hasCalibratedOrientRef.current = true;
    zeroAngleRef.current = Math.max(-20, Math.min(20, lastAngleRawRef.current));
    zeroGzRef.current = lastGzRef.current;
    zeroBetaRef.current = Math.max(35, Math.min(85, lastBetaRef.current));
    smoothAngleRef.current = 0;
    smoothPitchRef.current = 0;
    setSensorTiltDeg(0);
    setSensorPitchDrink(0);
  }, []);

  const requestAccess = useCallback(async () => {
    if (typeof window === 'undefined' || (!('DeviceMotionEvent' in window) && !('DeviceOrientationEvent' in window))) {
      setStatus('unsupported');
      return false;
    }

    const OrientationCtor = window.DeviceOrientationEvent as unknown as OrientationEventWithPermission;
    const MotionCtor = window.DeviceMotionEvent as unknown as MotionEventWithPermission;

    try {
      if (MotionCtor && typeof MotionCtor.requestPermission === 'function') {
        const motionRes = await MotionCtor.requestPermission();
        if (motionRes !== 'granted') {
          setStatus('denied');
          return false;
        }
      }
      if (OrientationCtor && typeof OrientationCtor.requestPermission === 'function') {
        const orientRes = await OrientationCtor.requestPermission();
        if (orientRes !== 'granted') {
          setStatus('denied');
          return false;
        }
      }
      hasCalibratedMotionRef.current = false;
      hasCalibratedOrientRef.current = false;
      setStatus('active');
      return true;
    } catch {
      setStatus('denied');
      return false;
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      hasMotionGravityRef.current = false;
      hasCalibratedMotionRef.current = false;
      hasCalibratedOrientRef.current = false;
      smoothAngleRef.current = 0;
      smoothPitchRef.current = 0;
      setSensorTiltDeg(0);
      setSensorPitchDrink(0);
      setSensorSloshAccel(0);
      setHasLiveOrientation(false);
      return;
    }

    if (typeof window === 'undefined' || (!('DeviceMotionEvent' in window) && !('DeviceOrientationEvent' in window))) {
      setStatus('unsupported');
      return;
    }

    const OrientationCtor = window.DeviceOrientationEvent as unknown as OrientationEventWithPermission;
    const MotionCtor = window.DeviceMotionEvent as unknown as MotionEventWithPermission;
    const needsPrompt =
      typeof OrientationCtor?.requestPermission === 'function' ||
      typeof MotionCtor?.requestPermission === 'function';

    if (!needsPrompt) {
      setStatus('active');
      return attachListeners();
    }

    if (status === 'active') {
      return attachListeners();
    }
  }, [enabled, status, attachListeners]);

  return {
    status,
    hasLiveOrientation,
    sensorTiltDeg,
    sensorPitchDrink,
    sensorSloshAccel,
    requestAccess,
    calibrate,
  };
}
