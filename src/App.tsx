import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Compass,
  Eye,
  EyeOff,
  GlassWater,
  Play,
  RefreshCw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { beerAudio } from './audio/beerAudio';
import { BeerCanvas } from './components/BeerCanvas';
import { useTiltSensors } from './hooks/useTiltSensors';
import { DEVICE_MODE_CONFIGS, DeviceMode } from './types/beer';

function getViewportDeviceMode(): DeviceMode {
  if (typeof window === 'undefined') return 'computer';
  return window.innerWidth < 768 ? 'phone' : 'computer';
}

export default function App() {
  const [started, setStarted] = useState<boolean>(false);
  const [deviceMode, setDeviceMode] = useState<DeviceMode>(getViewportDeviceMode);
  const [fillLevel, setFillLevel] = useState<number>(0.86);
  const [muted, setMuted] = useState<boolean>(false);

  const [dragTiltDeg, setDragTiltDeg] = useState<number | null>(null);
  const [dragPitch, setDragPitch] = useState<number>(0);
  const [keyTiltDeg, setKeyTiltDeg] = useState<number>(0);
  const [isHoldingDrink, setIsHoldingDrink] = useState<boolean>(false);

  const [pourTrigger, setPourTrigger] = useState<number>(0);
  const [shakeTrigger, setShakeTrigger] = useState<number>(0);
  const [clinkTrigger, setClinkTrigger] = useState<number>(0);
  const [hudHidden, setHudHidden] = useState<boolean>(false);

  const modeConfig = DEVICE_MODE_CONFIGS[deviceMode];
  const prevFillRef = useRef<number>(fillLevel);

  // Automatically adapt configuration between Phone (<768px) and Computer (>=768px) based on screen dimensions
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const syncMode = () => {
      const next: DeviceMode = mq.matches ? 'phone' : 'computer';
      setDeviceMode(next);
      setDragTiltDeg(null);
      setDragPitch(0);
      setKeyTiltDeg(0);
      setIsHoldingDrink(false);
      if (next === 'computer') {
        setHudHidden(false);
      }
    };
    syncMode();
    mq.addEventListener('change', syncMode);
    return () => mq.removeEventListener('change', syncMode);
  }, []);

  const handleShake = useCallback(() => {
    beerAudio.unlock();
    beerAudio.playShakeFizz();
    setShakeTrigger((n) => n + 1);
  }, []);

  const {
    status: sensorStatus,
    hasLiveOrientation,
    sensorTiltDeg,
    sensorPitchDrink,
    sensorSloshAccel,
    sensorVerticalAccel,
    requestAccess,
    calibrate,
  } = useTiltSensors({
    enabled: started && modeConfig.useMotionSensors,
    onShake: handleShake,
  });

  // Keyboard tilt for Computer configuration
  useEffect(() => {
    if (!started || !modeConfig.allowKeyboardTilt) {
      setKeyTiltDeg(0);
      return;
    }

    const keysDown = new Set<string>();
    const updateFromKeys = () => {
      if (keysDown.has('ArrowLeft') || keysDown.has('a') || keysDown.has('A')) {
        setKeyTiltDeg(-65);
      } else if (keysDown.has('ArrowRight') || keysDown.has('d') || keysDown.has('D')) {
        setKeyTiltDeg(65);
      } else {
        setKeyTiltDeg(0);
      }
      setIsHoldingDrink(keysDown.has(' ') || keysDown.has('b') || keysDown.has('B'));
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === ' ') e.preventDefault();
      keysDown.add(e.key);
      updateFromKeys();
    };

    const onKeyUp = (e: KeyboardEvent) => {
      keysDown.delete(e.key);
      updateFromKeys();
    };

    const onBlur = () => {
      keysDown.clear();
      setKeyTiltDeg(0);
      setIsHoldingDrink(false);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [started, modeConfig.allowKeyboardTilt]);

  useEffect(() => {
    if (prevFillRef.current > 0.02 && fillLevel <= 0.002) {
      beerAudio.updateDrinking(0);
      beerAudio.playFinish();
      setIsHoldingDrink(false);
    }
    prevFillRef.current = fillLevel;
  }, [fillLevel]);

  useEffect(() => {
    beerAudio.setMuted(muted);
  }, [muted]);

  useEffect(() => {
    return () => beerAudio.dispose();
  }, []);

  const handleStartExperience = useCallback(async () => {
    beerAudio.unlock();
    beerAudio.playClink();
    setStarted(true);
    if (modeConfig.useMotionSensors) {
      await requestAccess();
    }
  }, [modeConfig.useMotionSensors, requestAccess]);

  const effectiveTiltDeg = useMemo(() => {
    if (!started) return 0;
    if (dragTiltDeg !== null) return dragTiltDeg;
    if (isHoldingDrink) {
      return 48 + (1 - fillLevel) * 56;
    }
    if (modeConfig.allowKeyboardTilt && keyTiltDeg !== 0) {
      return keyTiltDeg;
    }
    if (modeConfig.useMotionSensors && hasLiveOrientation) {
      return sensorTiltDeg;
    }
    return 0;
  }, [
    started,
    dragTiltDeg,
    isHoldingDrink,
    fillLevel,
    modeConfig.allowKeyboardTilt,
    modeConfig.useMotionSensors,
    keyTiltDeg,
    hasLiveOrientation,
    sensorTiltDeg,
  ]);

  const effectivePitch = useMemo(() => {
    if (!started || modeConfig.rotateGlassVisual) return 0;
    if (isHoldingDrink) return 0.85;
    if (dragTiltDeg !== null && dragPitch > 0) return dragPitch;
    return modeConfig.useMotionSensors && hasLiveOrientation ? sensorPitchDrink : 0;
  }, [
    started,
    modeConfig.rotateGlassVisual,
    isHoldingDrink,
    dragTiltDeg,
    dragPitch,
    modeConfig.useMotionSensors,
    hasLiveOrientation,
    sensorPitchDrink,
  ]);

  const isEmpty = fillLevel <= 0.005;

  const handlePourFresh = useCallback(() => {
    beerAudio.unlock();
    beerAudio.playPour();
    setDragTiltDeg(null);
    setDragPitch(0);
    setPourTrigger((n) => n + 1);
  }, []);

  const handleClink = useCallback(() => {
    beerAudio.unlock();
    beerAudio.playClink();
    setClinkTrigger((n) => n + 1);
  }, []);

  const handleDrinkingFlow = useCallback((flowRate: number) => {
    beerAudio.updateDrinking(flowRate);
  }, []);

  const handleManualDrag = useCallback((tilt: number | null, pitch: number) => {
    setDragTiltDeg(tilt);
    setDragPitch(pitch);
  }, []);

  const handleCanvasTap = useCallback(() => {
    if (!started) return;
    beerAudio.unlock();
    if (hudHidden) {
      setHudHidden(false);
    } else {
      handleClink();
    }
  }, [started, hudHidden, handleClink]);

  const needsSensorPermission =
    started &&
    modeConfig.useMotionSensors &&
    typeof window !== 'undefined' &&
    (typeof (window.DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> })?.requestPermission ===
      'function' ||
      typeof (window.DeviceMotionEvent as unknown as { requestPermission?: () => Promise<string> })?.requestPermission ===
        'function') &&
    sensorStatus !== 'active';

  const hintText =
    deviceMode === 'phone' && sensorStatus === 'denied'
      ? 'Sensores bloqueados — arraste o copo ou mantenha Beber premido'
      : deviceMode === 'phone' && !hasLiveOrientation && !needsSensorPermission
      ? 'Arraste o copo ou mantenha Beber premido'
      : modeConfig.hint;

  return (
    <div
      className="relative h-[100dvh] w-full overflow-hidden bg-[#090705] text-[#FBF6EC] select-none"
      onPointerDown={() => beerAudio.unlock()}
    >
      {/* Minimal Top Bar without any device mode switches */}
      {!hudHidden && (
        <header className="pointer-events-none absolute inset-x-0 top-0 z-30 flex items-center justify-between gap-4 px-5 pt-4 sm:px-7 sm:pt-5">
          <h1 className="pointer-events-auto font-display truncate text-lg font-semibold tracking-tight text-[#FBF6EC] drop-shadow-sm sm:text-xl">
            Cerveja Interativa
          </h1>

          <div className="pointer-events-auto flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setMuted((m) => !m)}
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-white/15 bg-black/40 text-[#FBF6EC] backdrop-blur-md transition-colors hover:bg-black/60"
              aria-label={muted ? 'Ativar som' : 'Silenciar som'}
              title={muted ? 'Ativar som' : 'Silenciar som'}
            >
              {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            </button>

            {started && deviceMode === 'phone' && (
              <button
                type="button"
                onClick={() => setHudHidden(true)}
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-white/15 bg-black/40 text-[#FBF6EC] backdrop-blur-md transition-colors hover:bg-black/60"
                aria-label="Ocultar controlos"
                title="Ocultar controlos"
              >
                <EyeOff className="h-4 w-4" />
              </button>
            )}
          </div>
        </header>
      )}

      {/* Main Beer Glass Stage */}
      <main className="relative h-full w-full">
        <BeerCanvas
          targetTiltDeg={effectiveTiltDeg}
          pitchDrink={effectivePitch}
          sloshAccel={modeConfig.useMotionSensors ? sensorSloshAccel : 0}
          verticalAccel={modeConfig.useMotionSensors ? sensorVerticalAccel : 0}
          fillLevel={fillLevel}
          rotateGlassVisual={modeConfig.rotateGlassVisual}
          pourTrigger={pourTrigger}
          shakeTrigger={shakeTrigger}
          clinkTrigger={clinkTrigger}
          onFillChange={setFillLevel}
          onDrinkingFlow={handleDrinkingFlow}
          onManualDrag={started ? handleManualDrag : undefined}
          onCanvasTap={handleCanvasTap}
        />

        {/* Start Experience Overlay */}
        {!started && (
          <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/35 px-6 backdrop-blur-[2px]">
            <div className="flex max-w-xs flex-col items-center rounded-2xl border border-amber-200/15 bg-[#120D08]/88 px-7 py-6 text-center shadow-2xl backdrop-blur-md">
              <p className="font-display text-2xl font-semibold text-[#FBF6EC]">
                Pronto para beber?
              </p>
              <p className="mt-2 text-xs leading-relaxed text-[#D8C8AE]">
                {deviceMode === 'phone'
                  ? 'Incline o telemóvel para trás ou para o lado para beber.'
                  : 'Arraste o copo com o rato ou use o botão para inclinar.'}
              </p>
              <button
                type="button"
                onClick={handleStartExperience}
                className="mt-5 inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-6 text-sm font-semibold text-[#1A1004] shadow-lg transition-transform hover:bg-amber-400 active:scale-[0.98] whitespace-nowrap"
              >
                <Play className="h-4 w-4 fill-current" />
                Iniciar Experiência
              </button>
            </div>
          </div>
        )}

        {/* Empty Glass Prompt */}
        {started && isEmpty && (
          <div className="absolute inset-0 z-20 flex items-center justify-center px-6">
            <div className="flex flex-col items-center rounded-2xl border border-white/15 bg-[#120D08]/85 px-7 py-5 text-center shadow-2xl backdrop-blur-md">
              <p className="font-display text-2xl font-semibold text-[#FBF6EC]">Copo vazio</p>
              <button
                type="button"
                onClick={handlePourFresh}
                className="mt-4 inline-flex min-h-[48px] items-center gap-2 rounded-xl bg-amber-500 px-6 text-sm font-semibold text-[#1A1004] shadow-lg transition-transform hover:bg-amber-400 active:scale-[0.98] whitespace-nowrap"
              >
                <RefreshCw className="h-4 w-4" />
                Encher Copo
              </button>
            </div>
          </div>
        )}
      </main>

      {/* Minimal Bottom Controls */}
      {started && !hudHidden && (
        <div className="pointer-events-none fixed inset-x-0 bottom-5 z-30 flex flex-col items-center gap-2 px-4">
          <div className="pointer-events-auto flex items-center gap-2 rounded-2xl border border-white/15 bg-[#140E08]/80 p-1.5 shadow-2xl backdrop-blur-md">
            {needsSensorPermission && (
              <button
                type="button"
                onClick={requestAccess}
                className="flex min-h-[44px] items-center gap-1.5 rounded-xl bg-amber-500/20 px-3.5 text-xs font-medium text-amber-200 transition-colors hover:bg-amber-500/30 whitespace-nowrap shrink-0"
              >
                <Compass className="h-4 w-4" />
                Ativar Sensores
              </button>
            )}

            {deviceMode === 'phone' && !needsSensorPermission && hasLiveOrientation && (
              <button
                type="button"
                onClick={calibrate}
                className="flex min-h-[44px] items-center gap-1.5 rounded-xl bg-white/10 px-3.5 text-xs font-medium text-[#FBF6EC] transition-colors hover:bg-white/18 whitespace-nowrap shrink-0"
              >
                <Compass className="h-4 w-4" />
                Calibrar
              </button>
            )}

            <button
              type="button"
              onPointerDown={() => {
                beerAudio.unlock();
                setIsHoldingDrink(true);
              }}
              onPointerUp={() => setIsHoldingDrink(false)}
              onPointerLeave={() => setIsHoldingDrink(false)}
              onPointerCancel={() => setIsHoldingDrink(false)}
              disabled={isEmpty}
              className="flex min-h-[44px] items-center gap-1.5 rounded-xl bg-amber-500 px-5 text-xs font-semibold text-[#1A1004] transition-transform hover:bg-amber-400 active:scale-[0.97] disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <GlassWater className="h-4 w-4" />
              {isHoldingDrink ? 'A beber...' : 'Beber'}
            </button>

            <button
              type="button"
              onClick={handlePourFresh}
              className="flex min-h-[44px] items-center gap-1.5 rounded-xl bg-white/10 px-4 text-xs font-medium text-[#FBF6EC] transition-colors hover:bg-white/18 whitespace-nowrap shrink-0"
            >
              <RefreshCw className="h-4 w-4" />
              Encher Copo
            </button>
          </div>

          <p className="text-[11px] text-[#E5D7BE]/60 drop-shadow-sm">{hintText}</p>
        </div>
      )}

      {/* Restore HUD button when hidden */}
      {started && hudHidden && (
        <button
          type="button"
          onClick={() => setHudHidden(false)}
          className="fixed bottom-4 right-4 z-30 flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full bg-black/25 text-white/40 backdrop-blur-sm transition-opacity hover:text-white/90"
          aria-label="Mostrar controlos"
          title="Mostrar controlos"
        >
          <Eye className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}
