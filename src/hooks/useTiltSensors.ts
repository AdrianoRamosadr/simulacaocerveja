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

export function useTiltSensors({ enabled, onShake }: UseTiltSensorsOptions) {
  const [status, setStatus] = useState<SensorStatus>('idle');
  const [sensorTiltDeg, setSensorTiltDeg] = useState(0);
  const [sensorPitchDrink, setSensorPitchDrink] = useState(0);
  const [hasLiveOrientation, setHasLiveOrientation] = useState(false);

  const zeroGammaRef = useRef(0);
  const zeroBetaRef = useRef(65);
  const hasCalibratedInitialRef = useRef(false);
  const lastRawGammaRef = useRef(0);
  const lastRawBetaRef = useRef(65);
  const prevRawGammaRef = useRef<number | null>(null);
  const smoothGammaRef = useRef(0);
  const smoothPitchRef = useRef(0);
  const lastShakeTimeRef = useRef(0);
  const onShakeRef = useRef(onShake);
  onShakeRef.current = onShake;

  const attachListeners = useCallback(() => {
    const handleOrientation = (e: DeviceOrientationEvent) => {
      if (e.gamma === null && e.beta === null) return;
      setHasLiveOrientation(true);

      const rawGamma = e.gamma ?? 0;
      const rawBeta = e.beta ?? 65;

      // Capture natural resting angle on the very first real sensor reading
      if (!hasCalibratedInitialRef.current) {
        hasCalibratedInitialRef.current = true;
        zeroGammaRef.current = Math.max(-25, Math.min(25, rawGamma));
        zeroBetaRef.current = Math.max(38, Math.min(86, rawBeta));
        prevRawGammaRef.current = rawGamma;
      }

      lastRawGammaRef.current = rawGamma;
      lastRawBetaRef.current = rawBeta;

      // Guard against Euler gimbal wrap spikes when beta crosses 90 degrees
      let safeGamma = rawGamma;
      if (prevRawGammaRef.current !== null && Math.abs(rawGamma - prevRawGammaRef.current) > 65) {
        safeGamma = prevRawGammaRef.current;
      } else {
        prevRawGammaRef.current = rawGamma;
      }

      let targetTilt = safeGamma - zeroGammaRef.current;

      if (rawBeta < -15 || rawBeta > 135) {
        const sign = targetTilt >= 0 ? 1 : -1;
        targetTilt = sign * Math.max(Math.abs(targetTilt), 88);
      }

      targetTilt = Math.max(-110, Math.min(110, targetTilt));
      smoothGammaRef.current += (targetTilt - smoothGammaRef.current) * 0.24;
      setSensorTiltDeg(smoothGammaRef.current);

      // Detect natural drinking tilt backward toward mouth:
      // 1) Tipping top edge toward face (beta increases past ~88 deg)
      // 2) Tipping phone screen upward/flat (beta drops >22 deg below resting posture)
      let rawPitch = 0;
      const backwardThreshold = Math.max(18, zeroBetaRef.current - 22);
      if (rawBeta > 88) {
        rawPitch = Math.min(1, (rawBeta - 88) / 38);
      } else if (rawBeta < backwardThreshold && rawBeta > -65) {
        rawPitch = Math.min(1, (backwardThreshold - rawBeta) / 30);
      }

      smoothPitchRef.current += (rawPitch - smoothPitchRef.current) * 0.2;
      setSensorPitchDrink(smoothPitchRef.current);
    };

    const handleMotion = (e: DeviceMotionEvent) => {
      const acc = e.acceleration || e.accelerationIncludingGravity;
      if (!acc) return;
      const mag = Math.hypot(acc.x ?? 0, acc.y ?? 0, acc.z ?? 0);
      const threshold = e.acceleration ? 13 : 22;
      const now = performance.now();
      if (mag > threshold && now - lastShakeTimeRef.current > 900) {
        lastShakeTimeRef.current = now;
        onShakeRef.current();
      }
    };

    window.addEventListener('deviceorientation', handleOrientation);
    window.addEventListener('devicemotion', handleMotion);

    return () => {
      window.removeEventListener('deviceorientation', handleOrientation);
      window.removeEventListener('devicemotion', handleMotion);
    };
  }, []);

  const calibrate = useCallback(() => {
    hasCalibratedInitialRef.current = true;
    zeroGammaRef.current = Math.max(-25, Math.min(25, lastRawGammaRef.current));
    zeroBetaRef.current = Math.max(38, Math.min(86, lastRawBetaRef.current));
    prevRawGammaRef.current = lastRawGammaRef.current;
    smoothGammaRef.current = 0;
    smoothPitchRef.current = 0;
    setSensorTiltDeg(0);
    setSensorPitchDrink(0);
  }, []);

  const requestAccess = useCallback(async () => {
    if (typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) {
      setStatus('unsupported');
      return false;
    }

    const OrientationCtor = window.DeviceOrientationEvent as unknown as OrientationEventWithPermission;
    const MotionCtor = window.DeviceMotionEvent as unknown as MotionEventWithPermission;

    try {
      if (typeof OrientationCtor.requestPermission === 'function') {
        const res = await OrientationCtor.requestPermission();
        if (res !== 'granted') {
          setStatus('denied');
          return false;
        }
      }
      if (MotionCtor && typeof MotionCtor.requestPermission === 'function') {
        await MotionCtor.requestPermission().catch(() => 'denied');
      }
      hasCalibratedInitialRef.current = false;
      setStatus('active');
      return true;
    } catch {
      setStatus('denied');
      return false;
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      hasCalibratedInitialRef.current = false;
      prevRawGammaRef.current = null;
      smoothGammaRef.current = 0;
      smoothPitchRef.current = 0;
      setSensorTiltDeg(0);
      setSensorPitchDrink(0);
      setHasLiveOrientation(false);
      return;
    }

    if (typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) {
      setStatus('unsupported');
      return;
    }

    const OrientationCtor = window.DeviceOrientationEvent as unknown as OrientationEventWithPermission;
    if (typeof OrientationCtor.requestPermission !== 'function') {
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
    requestAccess,
    calibrate,
  };
}
