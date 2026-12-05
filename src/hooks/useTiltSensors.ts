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
  const [sensorVerticalAccel, setSensorVerticalAccel] = useState(0);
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
  const smoothSloshRef = useRef(0);
  const smoothVertRef = useRef(0);

  const lastMotionTimeRef = useRef(0);
  const lastOrientTimeRef = useRef(0);
  const lastShakeTimeRef = useRef(0);
  const onShakeRef = useRef(onShake);
  onShakeRef.current = onShake;

  const attachListeners = useCallback(() => {
    const handleMotion = (e: DeviceMotionEvent) => {
      const gAcc = e.accelerationIncludingGravity;
      const now = performance.now();
      const dt = lastMotionTimeRef.current > 0 ? Math.min(0.05, Math.max(0.004, (now - lastMotionTimeRef.current) / 1000)) : 0.016;
      lastMotionTimeRef.current = now;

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

        // Frame-rate-independent exponential low-pass filter (tau = 0.065s)
        const gravAlpha = 1 - Math.exp(-dt / 0.065);
        smoothGxRef.current += (rawGx - smoothGxRef.current) * gravAlpha;
        smoothGyRef.current += (rawGy - smoothGyRef.current) * gravAlpha;

        // Extract clean hand acceleration (prefer hardware e.acceleration if available, else high-pass delta)
        const linAcc = e.acceleration;
        let lateralJolt = 0;
        let verticalJolt = 0;
        if (linAcc && linAcc.x !== null && linAcc.y !== null) {
          lateralJolt = (linAcc.x ?? 0) * p;
          verticalJolt = -(linAcc.y ?? 0) * p;
        } else {
          lateralJolt = rawGx - smoothGxRef.current;
          verticalJolt = rawGy - smoothGyRef.current;
        }

        const sloshAlpha = 1 - Math.exp(-dt / 0.045);
        smoothSloshRef.current += (Math.max(-18, Math.min(18, lateralJolt)) - smoothSloshRef.current) * sloshAlpha;
        smoothVertRef.current += (Math.max(-18, Math.min(18, verticalJolt)) - smoothVertRef.current) * sloshAlpha;
        setSensorSloshAccel(smoothSloshRef.current);
        setSensorVerticalAccel(smoothVertRef.current);

        const inPlaneMag = Math.hypot(smoothGxRef.current, smoothGyRef.current);
        if (inPlaneMag > 1.5) {
          const rawAngle = (Math.atan2(smoothGxRef.current, smoothGyRef.current) * 180) / Math.PI;
          lastAngleRawRef.current = rawAngle;

          if (!hasCalibratedMotionRef.current) {
            hasCalibratedMotionRef.current = true;
            zeroAngleRef.current = Math.max(-15, Math.min(15, rawAngle));
            zeroGzRef.current = rawGz;
          }

          const relativeAngle = shortestAngleDiff(rawAngle, zeroAngleRef.current);
          const angleDiff = shortestAngleDiff(relativeAngle, smoothAngleRef.current);
          // Deadband for tiny micro-jitter (< 0.25 deg) while preserving fluid response
          const angleAlpha = 1 - Math.exp(-dt / 0.055);
          if (Math.abs(angleDiff) > 0.2) {
            smoothAngleRef.current += angleDiff * angleAlpha;
          }
          setSensorTiltDeg(smoothAngleRef.current);
        }

        lastGzRef.current = rawGz;
        const gzShift = Math.abs(rawGz - zeroGzRef.current);
        let rawPitch = 0;
        if (gzShift > 2.8 && inPlaneMag < 9.0) {
          rawPitch = Math.min(1, (gzShift - 2.8) / 5.4);
        }
        const pitchAlpha = 1 - Math.exp(-dt / 0.085);
        smoothPitchRef.current += (rawPitch - smoothPitchRef.current) * pitchAlpha;
        setSensorPitchDrink(smoothPitchRef.current);
      }

      // Shake detection
      const shakeAcc = e.acceleration || e.accelerationIncludingGravity;
      if (shakeAcc) {
        const mag = Math.hypot(shakeAcc.x ?? 0, shakeAcc.y ?? 0, shakeAcc.z ?? 0);
        const threshold = e.acceleration ? 13 : 22;
        if (mag > threshold && now - lastShakeTimeRef.current > 900) {
          lastShakeTimeRef.current = now;
          onShakeRef.current();
        }
      }
    };

    const handleOrientation = (e: DeviceOrientationEvent) => {
      if (e.gamma === null && e.beta === null) return;
      setHasLiveOrientation(true);

      const now = performance.now();
      const dt = lastOrientTimeRef.current > 0 ? Math.min(0.05, Math.max(0.004, (now - lastOrientTimeRef.current) / 1000)) : 0.016;
      lastOrientTimeRef.current = now;

      const rawGamma = e.gamma ?? 0;
      const rawBeta = e.beta ?? 65;
      lastBetaRef.current = rawBeta;

      if (!hasCalibratedOrientRef.current) {
        hasCalibratedOrientRef.current = true;
        zeroBetaRef.current = Math.max(35, Math.min(85, rawBeta));
      }

      if (!hasMotionGravityRef.current) {
        let targetTilt = Math.max(-110, Math.min(110, rawGamma));
        if (rawBeta < -15 || rawBeta > 135) {
          const sign = targetTilt >= 0 ? 1 : -1;
          targetTilt = sign * Math.max(Math.abs(targetTilt), 88);
        }
        const alpha = 1 - Math.exp(-dt / 0.065);
        smoothAngleRef.current += (targetTilt - smoothAngleRef.current) * alpha;
        setSensorTiltDeg(smoothAngleRef.current);

        let rawPitch = 0;
        const backwardThreshold = Math.max(18, zeroBetaRef.current - 22);
        if (rawBeta > 90) {
          rawPitch = Math.min(1, (rawBeta - 90) / 38);
        } else if (rawBeta < backwardThreshold && rawBeta > -65) {
          rawPitch = Math.min(1, (backwardThreshold - rawBeta) / 30);
        }
        const pitchAlpha = 1 - Math.exp(-dt / 0.085);
        smoothPitchRef.current += (rawPitch - smoothPitchRef.current) * pitchAlpha;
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
    smoothSloshRef.current = 0;
    smoothVertRef.current = 0;
    setSensorTiltDeg(0);
    setSensorPitchDrink(0);
    setSensorSloshAccel(0);
    setSensorVerticalAccel(0);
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
      lastMotionTimeRef.current = 0;
      lastOrientTimeRef.current = 0;
      smoothAngleRef.current = 0;
      smoothPitchRef.current = 0;
      smoothSloshRef.current = 0;
      smoothVertRef.current = 0;
      setSensorTiltDeg(0);
      setSensorPitchDrink(0);
      setSensorSloshAccel(0);
      setSensorVerticalAccel(0);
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
    sensorVerticalAccel,
    requestAccess,
    calibrate,
  };
}
