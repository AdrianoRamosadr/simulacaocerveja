import React, { useEffect, useRef } from 'react';

interface Point {
  x: number;
  y: number;
}

interface Bubble {
  x: number;
  y: number;
  r: number;
  speed: number;
  wobblePhase: number;
  wobbleAmp: number;
  alpha: number;
  columnAnchor: number | null;
}

interface SplashDrop {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  alpha: number;
  isFoam: boolean;
}

interface CondensationDrop {
  nx: number;
  ny: number;
  r: number;
  alpha: number;
  isDrip: boolean;
  dripSpeed: number;
  trail: number;
}

interface LacingPatch {
  nx: number;
  ny: number;
  rx: number;
  ry: number;
  alpha: number;
  rotation: number;
}

export interface BeerCanvasProps {
  targetTiltDeg: number;
  pitchDrink: number;
  sloshAccel?: number;
  verticalAccel?: number;
  fillLevel: number;
  rotateGlassVisual: boolean;
  pourTrigger: number;
  shakeTrigger: number;
  clinkTrigger: number;
  onFillChange: (newFill: number) => void;
  onDrinkingFlow: (flowRate: number) => void;
  onManualDrag?: (tiltDeg: number | null, pitch: number) => void;
  onCanvasTap?: () => void;
}

const WAVE_COUNT = 46;
const FIXED_DT = 1 / 120;

function shortestAngleDiff(target: number, current: number): number {
  let diff = ((target - current + 540) % 360) - 180;
  if (diff < -180) diff += 360;
  return diff;
}

function rotatePoint(p: Point, cx: number, cy: number, rad: number): Point {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const dx = p.x - cx;
  const dy = p.y - cy;
  return {
    x: cx + dx * c - dy * s,
    y: cy + dx * s + dy * c,
  };
}

function buildPintPolygon(cx: number, topY: number, width: number, height: number): Point[] {
  const halfTop = width * 0.5;
  const halfBelly = width * 0.515;
  const halfWaist = width * 0.43;
  const halfBot = width * 0.345;
  const botY = topY + height;

  return [
    { x: cx - halfTop, y: topY },
    { x: cx + halfTop, y: topY },
    { x: cx + halfBelly, y: topY + height * 0.18 },
    { x: cx + halfWaist, y: topY + height * 0.56 },
    { x: cx + halfBot, y: botY - 12 },
    { x: cx + halfBot - 10, y: botY },
    { x: cx - halfBot + 10, y: botY },
    { x: cx - halfBot, y: botY - 12 },
    { x: cx - halfWaist, y: topY + height * 0.56 },
    { x: cx - halfBelly, y: topY + height * 0.18 },
  ];
}

function clipPolygonHalfPlane(poly: Point[], gx: number, gy: number, cx: number, cy: number, threshold: number): Point[] {
  if (poly.length === 0) return [];
  const out: Point[] = [];
  const depth = (p: Point) => (p.x - cx) * gx + (p.y - cy) * gy;

  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const da = depth(a) - threshold;
    const db = depth(b) - threshold;
    const aIn = da >= 0;
    const bIn = db >= 0;

    if (aIn && bIn) {
      out.push(b);
    } else if (aIn && !bIn) {
      const t = da / (da - db);
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    } else if (!aIn && bIn) {
      const t = da / (da - db);
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      out.push(b);
    }
  }
  return out;
}

function polygonArea(poly: Point[]): number {
  if (poly.length < 3) return 0;
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    area += a.x * b.y - b.x * a.y;
  }
  return Math.abs(area) * 0.5;
}

export const BeerCanvas: React.FC<BeerCanvasProps> = ({
  targetTiltDeg,
  pitchDrink,
  sloshAccel = 0,
  verticalAccel = 0,
  fillLevel,
  rotateGlassVisual,
  pourTrigger,
  shakeTrigger,
  clinkTrigger,
  onFillChange,
  onDrinkingFlow,
  onManualDrag,
  onCanvasTap,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const propsRef = useRef({
    targetTiltDeg,
    pitchDrink,
    sloshAccel,
    verticalAccel,
    fillLevel,
    rotateGlassVisual,
    onFillChange,
    onDrinkingFlow,
    onManualDrag,
    onCanvasTap,
  });

  propsRef.current = {
    targetTiltDeg,
    pitchDrink,
    sloshAccel,
    verticalAccel,
    fillLevel,
    rotateGlassVisual,
    onFillChange,
    onDrinkingFlow,
    onManualDrag,
    onCanvasTap,
  };

  const simRef = useRef({
    // Independent Glass Rigid-Body State
    glassAngleDeg: 0,
    glassAngVel: 0,
    glassSwayX: 0,
    glassSwayY: 0,
    glassSwayVx: 0,
    glassSwayVy: 0,
    glassPitch: 0,
    glassPitchVel: 0,

    // Independent Liquid & Pendulum Slosh State
    liquidGravAngleDeg: 0,
    liquidSloshDeg: 0,
    liquidSloshVel: 0,
    waveOffsets: new Float32Array(WAVE_COUNT),
    waveVels: new Float32Array(WAVE_COUNT),

    bubbles: [] as Bubble[],
    splashDrops: [] as SplashDrop[],
    condensation: [] as CondensationDrop[],
    lacing: [] as LacingPatch[],

    pourAnim: 0,
    isPouring: false,
    clinkFlash: 0,
    shakeEnergy: 0,
    emptyAnim: 0,
    wasEmpty: false,
    lastFillForLace: fillLevel,
    lastSplashTime: 0,

    isDragging: false,
    dragStartX: 0,
    dragStartY: 0,
    dragStartDeg: 0,
    dragMoved: false,
    internalFill: fillLevel,
    lastReportedFill: fillLevel,
    foamRatio: 1.0,
    prevTargetDeg: 0,
  });

  useEffect(() => {
    if (pourTrigger > 0) {
      const sim = simRef.current;
      sim.isPouring = true;
      sim.pourAnim = 0;
      sim.internalFill = 0.04;
      sim.foamRatio = 1.08;
      sim.emptyAnim = 0;
      sim.wasEmpty = false;
      sim.lacing = [];
      sim.splashDrops = [];
      for (let i = 0; i < WAVE_COUNT; i++) {
        sim.waveVels[i] += (Math.random() - 0.5) * 85;
      }
    }
  }, [pourTrigger]);

  useEffect(() => {
    if (shakeTrigger > 0) {
      const sim = simRef.current;
      sim.shakeEnergy = 1;
      sim.foamRatio = Math.min(1.4, sim.foamRatio + 0.32);
      sim.liquidSloshVel += (Math.random() > 0.5 ? 1 : -1) * 75;
      for (let i = 0; i < WAVE_COUNT; i++) {
        sim.waveVels[i] += Math.sin(i * 0.7) * 165 + (Math.random() - 0.5) * 70;
      }
    }
  }, [shakeTrigger]);

  useEffect(() => {
    if (clinkTrigger > 0) {
      const sim = simRef.current;
      sim.clinkFlash = 1;
      sim.glassSwayVx += 28;
      sim.liquidSloshVel -= 22;
      for (let i = 0; i < WAVE_COUNT; i++) {
        sim.waveVels[i] += Math.cos(i * 0.9) * 75;
      }
    }
  }, [clinkTrigger]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const sim = simRef.current;

    const initParticles = (w: number, h: number) => {
      if (sim.bubbles.length === 0) {
        const columns = [-0.14, 0.04, 0.19];
        for (let i = 0; i < 230; i++) {
          const inStream = i < 75;
          sim.bubbles.push({
            x: Math.random() * w,
            y: Math.random() * h,
            r: inStream ? 0.75 + Math.random() * 1.45 : 0.7 + Math.random() * 2.5,
            speed: inStream ? 75 + Math.random() * 75 : 42 + Math.random() * 105,
            wobblePhase: Math.random() * Math.PI * 2,
            wobbleAmp: inStream ? 2 + Math.random() * 4 : 4 + Math.random() * 11,
            alpha: inStream ? 0.45 + Math.random() * 0.45 : 0.25 + Math.random() * 0.6,
            columnAnchor: inStream ? columns[i % columns.length] : null,
          });
        }
      }
      if (sim.condensation.length === 0) {
        for (let i = 0; i < 95; i++) {
          const isDrip = i < 7;
          sim.condensation.push({
            nx: 0.08 + Math.random() * 0.84,
            ny: 0.1 + Math.random() * 0.82,
            r: isDrip ? 2.4 + Math.random() * 1.8 : 0.9 + Math.random() * 2.2,
            alpha: 0.22 + Math.random() * 0.42,
            isDrip,
            dripSpeed: isDrip ? 0.014 + Math.random() * 0.022 : 0,
            trail: 0,
          });
        }
      }
    };

    let rafId = 0;
    let lastTime = performance.now();
    let accumulator = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
      initParticles(rect.width, rect.height);
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const stepPhysics = (dt: number, now: number) => {
      const {
        targetTiltDeg: targetDeg,
        pitchDrink: targetPitch,
        sloshAccel: extSlosh,
        verticalAccel: extVert,
        rotateGlassVisual: rotateGlass,
      } = propsRef.current;

      // 1. Pouring fill animation
      if (sim.isPouring) {
        sim.pourAnim += dt * 0.82;
        const p = Math.min(1, sim.pourAnim);
        const eased = 1 - Math.pow(1 - p, 2.2);
        sim.internalFill = Math.max(sim.internalFill, 0.04 + eased * 0.84);
        for (let i = 0; i < WAVE_COUNT; i++) {
          const distCenter = Math.abs(i / (WAVE_COUNT - 1) - 0.5);
          sim.waveVels[i] += Math.sin(now * 0.02 + i) * (1 - distCenter) * 16;
        }
        if (p >= 1) {
          sim.isPouring = false;
        }
      }

      // 2. Independent Glass Rigid-Body Spring-Damper
      // In Phone mode, glass follows hand subtly (0.28x) with inertia lag; in Computer mode, full tilt
      const targetGlassAngle = rotateGlass
        ? targetDeg
        : Math.max(-24, Math.min(24, targetDeg * 0.28));

      const glassDiff = shortestAngleDiff(targetGlassAngle, sim.glassAngleDeg);
      const prevGlassVel = sim.glassAngVel;
      sim.glassAngVel += (glassDiff * 56 - sim.glassAngVel * 9.8) * dt;
      sim.glassAngleDeg += sim.glassAngVel * dt;
      const glassAngAccel = (sim.glassAngVel - prevGlassVel) / dt;

      // Glass perspective pitch spring
      const pitchDiff = targetPitch - sim.glassPitch;
      sim.glassPitchVel += (pitchDiff * 48 - sim.glassPitchVel * 10.2) * dt;
      sim.glassPitch = Math.max(0, Math.min(1, sim.glassPitch + sim.glassPitchVel * dt));

      // Hand-held glass sway & micro-vibrations (natural inertia, never static)
      const targetVelInput = shortestAngleDiff(targetDeg, sim.prevTargetDeg) / dt;
      sim.prevTargetDeg = targetDeg;

      const swayDriveX = extSlosh * 4.5 + sim.glassAngVel * 0.16;
      const swayDriveY = extVert * 3.5 + sim.glassPitchVel * 14;
      sim.glassSwayVx += (-sim.glassSwayX * 42 - sim.glassSwayVx * 7.8 + swayDriveX) * dt;
      sim.glassSwayVy += (-sim.glassSwayY * 46 - sim.glassSwayVy * 8.2 + swayDriveY) * dt;
      sim.glassSwayX = Math.max(-18, Math.min(18, sim.glassSwayX + sim.glassSwayVx * dt));
      sim.glassSwayY = Math.max(-14, Math.min(14, sim.glassSwayY + sim.glassSwayVy * dt));

      // 3. Independent Liquid Gravity & Inertial Pendulum Slosh
      // True gravity angle in screen space is 0 on Computer (table gravity), or targetDeg on Phone
      const trueGravityTarget = rotateGlass ? 0 : targetDeg;
      const gravDiff = shortestAngleDiff(trueGravityTarget, sim.liquidGravAngleDeg);
      sim.liquidGravAngleDeg += gravDiff * Math.min(1, dt * 16);

      // Liquid reacts IN THE OPPOSITE DIRECTION to glass acceleration & hand movement!
      const inertialTorque =
        -glassAngAccel * 0.18 -
        extSlosh * 18 -
        sim.glassSwayVx * 1.4 -
        Math.max(-280, Math.min(280, targetVelInput)) * 0.04;

      // Damped harmonic pendulum (omega ~ 5.2 rad/s, natural settling over ~2s)
      sim.liquidSloshVel += (-28 * sim.liquidSloshDeg - 2.9 * sim.liquidSloshVel + inertialTorque) * dt;
      sim.liquidSloshDeg = Math.max(-20, Math.min(20, sim.liquidSloshDeg + sim.liquidSloshVel * dt));

      // 4. Traveling Surface Waves coupled to pendulum & wall reflections
      const waveDrive = -sim.liquidSloshVel * 0.35 - glassAngAccel * 0.09 - extSlosh * 7.5;
      for (let i = 0; i < WAVE_COUNT; i++) {
        const normPos = i / (WAVE_COUNT - 1) - 0.5;
        sim.waveVels[i] += waveDrive * normPos * dt;
        const springForce = -115 * sim.waveOffsets[i];
        sim.waveVels[i] += springForce * dt;
        sim.waveVels[i] *= Math.exp(-3.1 * dt);
        sim.waveOffsets[i] += sim.waveVels[i] * dt;
      }

      for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < WAVE_COUNT; i++) {
          if (i > 0) {
            const dL = 0.24 * (sim.waveOffsets[i] - sim.waveOffsets[i - 1]);
            sim.waveVels[i - 1] += dL * 42 * dt;
          }
          if (i < WAVE_COUNT - 1) {
            const dR = 0.24 * (sim.waveOffsets[i] - sim.waveOffsets[i + 1]);
            sim.waveVels[i + 1] += dR * 42 * dt;
          }
        }
      }

      // Soft tanh saturation prevents artificial or exaggerated wave spikes
      for (let i = 0; i < WAVE_COUNT; i++) {
        sim.waveOffsets[i] = 22 * Math.tanh(sim.waveOffsets[i] / 22);
      }

      sim.shakeEnergy = Math.max(0, sim.shakeEnergy - dt * 0.45);
      sim.clinkFlash = Math.max(0, sim.clinkFlash - dt * 2.2);
    };

    const render = (now: number) => {
      const frameDt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      accumulator += frameDt;
      let substeps = 0;
      while (accumulator >= FIXED_DT && substeps < 5) {
        stepPhysics(FIXED_DT, now);
        accumulator -= FIXED_DT;
        substeps++;
      }
      if (accumulator > FIXED_DT * 2) accumulator = 0;

      const {
        rotateGlassVisual: rotateGlass,
        onFillChange: emitFill,
        onDrinkingFlow: emitFlow,
      } = propsRef.current;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const W = canvas.width / dpr;
      const H = canvas.height / dpr;
      if (W <= 0 || H <= 0) {
        rafId = requestAnimationFrame(render);
        return;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, W, H);

      // Subtle organic hand-holding breathing drift + spring sway + pitch perspective
      const microBreathX = Math.sin(now * 0.0011) * 0.7 + Math.cos(now * 0.0023) * 0.35;
      const microBreathY = Math.cos(now * 0.0014) * 0.65;

      const baseGlassH = Math.min(H * 0.74, 560);
      const gHeight = baseGlassH * (1 - sim.glassPitch * 0.065);
      const gWidth = Math.min(W * 0.76, baseGlassH * 0.54);
      const cx = W * 0.5 + sim.glassSwayX + microBreathX;
      const gTop = (H - gHeight) * 0.48 + sim.glassSwayY + microBreathY - sim.glassPitch * 10;
      const gLeft = cx - gWidth * 0.5;
      const cy = gTop + gHeight * 0.5;

      const glassRad = (sim.glassAngleDeg * Math.PI) / 180;
      const uprightPoly = buildPintPolygon(cx, gTop, gWidth, gHeight);
      const glassPoly = uprightPoly.map((p) => rotatePoint(p, cx, cy, glassRad));

      // Independent liquid gravity angle (aligned with Earth's gravity + pendulum inertia)
      const liquidWorldDeg = sim.liquidGravAngleDeg + sim.liquidSloshDeg;
      const liquidRad = (liquidWorldDeg * Math.PI) / 180;
      const gx = Math.sin(liquidRad);
      const gy = Math.cos(liquidRad);
      const tx = gy;
      const ty = -gx;

      // Pure gravity direction (without pendulum offset) for rising bubbles & splash droplets
      const pureGravRad = (sim.liquidGravAngleDeg * Math.PI) / 180;
      const pureGx = Math.sin(pureGravRad);
      const pureGy = Math.cos(pureGravRad);
      const pureTx = pureGy;
      const pureTy = -pureGx;

      // Backward mouth-tilt visually raises liquid toward the upper rim ONLY in Phone mode (!rotateGlass)
      const apparentFill =
        sim.internalFill <= 0.002
          ? 0
          : rotateGlass
          ? sim.internalFill
          : Math.min(0.98, sim.internalFill + sim.glassPitch * (0.98 - sim.internalFill));
      const totalArea = polygonArea(glassPoly);
      const depthOf = (p: Point) => (p.x - cx) * gx + (p.y - cy) * gy;

      let minD = Infinity;
      let maxD = -Infinity;
      for (const v of glassPoly) {
        const d = depthOf(v);
        if (d < minD) minD = d;
        if (d > maxD) maxD = d;
      }

      const targetArea = Math.max(0, Math.min(1, apparentFill)) * totalArea;
      let lo = minD;
      let hi = maxD;
      for (let iter = 0; iter < 12; iter++) {
        const mid = (lo + hi) * 0.5;
        const clipped = clipPolygonHalfPlane(glassPoly, gx, gy, cx, cy, mid);
        const area = polygonArea(clipped);
        if (area > targetArea) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      const surfaceDepth = (lo + hi) * 0.5;

      // Drinking physics: identify whichever rim is actually lowest under gravity
      const topLeftDepth = depthOf(glassPoly[0]);
      const topRightDepth = depthOf(glassPoly[1]);
      // Note: rotatePoint(+rad) moves top clockwise (+x), while gravity(+rad) points (+sin, +cos),
      // so the relative tilt angle between glass axis and gravity is liquid - (-glass) = liquid + glass.
      const relativeTiltDeg = shortestAngleDiff(sim.liquidGravAngleDeg, -sim.glassAngleDeg);
      const tiltAbs = Math.abs(relativeTiltDeg);

      const pouringRight = topRightDepth >= topLeftDepth;
      const lowerRimPoint = pouringRight ? glassPoly[1] : glassPoly[0];
      const upperRimPoint = pouringRight ? glassPoly[0] : glassPoly[1];
      const lowerRimDepth = pouringRight ? topRightDepth : topLeftDepth;
      const upperRimDepth = pouringRight ? topLeftDepth : topRightDepth;

      let flowRate = 0;
      if (!sim.isPouring && sim.internalFill > 0.002) {
        // Liquid fills depths >= surfaceDepth; when lowerRimDepth >= surfaceDepth, beer reaches the rim lip
        const rimSubmersion = lowerRimDepth + 2 - surfaceDepth;
        if (rimSubmersion > 0 && tiltAbs > 14) {
          const immersion = Math.min(1, rimSubmersion / Math.max(95, gHeight * 0.3));
          const tiltFactor = Math.min(1, (tiltAbs - 14) / 72);
          flowRate = Math.min(1, Math.max(0.05, immersion * 0.78 + tiltFactor * 0.42));
        }
        if (!rotateGlass && sim.glassPitch > 0.24 && apparentFill >= 0.68) {
          const pitchFlow = Math.min(1, ((sim.glassPitch - 0.22) / 0.68) * 0.9);
          flowRate = Math.max(flowRate, pitchFlow);
        }
      }

      if (flowRate > 0.01 && sim.internalFill > 0) {
        const drainAmount = flowRate * 0.24 * frameDt;
        sim.internalFill = Math.max(0, sim.internalFill - drainAmount);
        sim.foamRatio = Math.max(0.42, sim.foamRatio - flowRate * 0.065 * frameDt);
        const rimSide = pouringRight ? WAVE_COUNT - 3 : 2;
        sim.waveVels[rimSide] += (Math.random() - 0.5) * 22 * flowRate;
      }

      if (sim.internalFill <= 0.002) {
        sim.internalFill = 0;
        flowRate = 0;
        if (!sim.wasEmpty) {
          sim.wasEmpty = true;
          sim.emptyAnim = 0.001;
        }
      }

      if (sim.wasEmpty && sim.emptyAnim < 1) {
        sim.emptyAnim = Math.min(1, sim.emptyAnim + frameDt * 0.55);
      }

      if (Math.abs(sim.internalFill - sim.lastReportedFill) > 0.006 || (sim.internalFill === 0 && sim.lastReportedFill !== 0)) {
        sim.lastReportedFill = sim.internalFill;
        emitFill(sim.internalFill);
      }
      emitFlow(flowRate);

      // Belgian foam lacing along glass walls
      if (sim.lastFillForLace - sim.internalFill > 0.028 && sim.internalFill > 0.04) {
        sim.lastFillForLace = sim.internalFill;
        if (sim.lacing.length < 38) {
          const side = Math.random() > 0.5 ? 0.11 + Math.random() * 0.24 : 0.65 + Math.random() * 0.24;
          sim.lacing.push({
            nx: side,
            ny: Math.max(0.1, 1 - sim.internalFill - 0.02 + (Math.random() - 0.5) * 0.05),
            rx: 6 + Math.random() * 14,
            ry: 2.5 + Math.random() * 5.5,
            alpha: 0.34 + Math.random() * 0.32,
            rotation: (Math.random() - 0.5) * 0.45,
          });
        }
      } else if (sim.internalFill > sim.lastFillForLace) {
        sim.lastFillForLace = sim.internalFill;
      }

      // Compute tight surface points along the liquid interface
      const span = Math.max(gWidth, gHeight) * 0.68;
      const deepExt = Math.hypot(gWidth, gHeight) * 1.4;
      const surfPoints: Point[] = [];
      for (let i = 0; i < WAVE_COUNT; i++) {
        const frac = i / (WAVE_COUNT - 1);
        const s = (frac - 0.5) * 2 * span;
        const wOff = sim.waveOffsets[i];
        surfPoints.push({
          x: cx + gx * surfaceDepth + tx * s - gx * wOff,
          y: cy + gy * surfaceDepth + ty * s - gy * wOff,
        });
      }

      // Spawn subtle internal micro-splashes aligned directly with the tilted wave crest
      const wallEnergy = Math.max(Math.abs(sim.waveVels[2]), Math.abs(sim.waveVels[WAVE_COUNT - 3]), Math.abs(sim.liquidSloshVel));
      if (
        sim.internalFill > 0.12 &&
        sim.internalFill < 0.9 &&
        wallEnergy > 68 &&
        now - sim.lastSplashTime > 180 &&
        sim.splashDrops.length < 18
      ) {
        sim.lastSplashTime = now;
        const hitRight = sim.waveVels[WAVE_COUNT - 3] > Math.abs(sim.waveVels[2]);
        const crestPt = surfPoints[hitRight ? Math.floor(WAVE_COUNT * 0.72) : Math.floor(WAVE_COUNT * 0.28)];
        for (let k = 0; k < 2; k++) {
          const inward = hitRight ? -1 : 1;
          const vUp = -(46 + Math.random() * 52);
          const vIn = inward * (20 + Math.random() * 38);
          sim.splashDrops.push({
            x: crestPt.x - pureGx * 4 + pureTx * (Math.random() - 0.5) * 12,
            y: crestPt.y - pureGy * 4 + pureTy * (Math.random() - 0.5) * 12,
            vx: -pureGx * (-vUp) + pureTx * vIn,
            vy: -pureGy * (-vUp) + pureTy * vIn,
            r: 1.4 + Math.random() * 1.8,
            alpha: 0.78,
            isFoam: Math.random() > 0.45,
          });
        }
      }

      // 1. Warm backlit golden glow behind glass
      const glowAlpha = 0.06 + sim.internalFill * 0.28;
      const aura = ctx.createRadialGradient(cx, cy, gWidth * 0.08, cx, cy, gHeight * 0.85);
      aura.addColorStop(0, `rgba(245, 174, 24, ${glowAlpha})`);
      aura.addColorStop(0.55, `rgba(180, 95, 8, ${glowAlpha * 0.4})`);
      aura.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = aura;
      ctx.fillRect(0, 0, W, H);

      // Bar reflection beneath glass (fades naturally when glass tilts/lifts)
      const tableY = gTop + gHeight + 12;
      const uprightFactor = Math.max(0.15, 1 - Math.abs(sim.glassAngleDeg) / 70);
      const tableRef = ctx.createRadialGradient(cx, tableY, 4, cx, tableY, gWidth * 0.55);
      tableRef.addColorStop(0, `rgba(245, 180, 40, ${(0.08 + sim.internalFill * 0.16) * uprightFactor})`);
      tableRef.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = tableRef;
      ctx.fillRect(cx - gWidth * 0.65, tableY - 22, gWidth * 1.3, 44);

      const traceGlassPath = () => {
        ctx.beginPath();
        ctx.moveTo(glassPoly[0].x, glassPoly[0].y);
        for (let i = 1; i < glassPoly.length; i++) {
          ctx.lineTo(glassPoly[i].x, glassPoly[i].y);
        }
        ctx.closePath();
      };

      // Glass empty translucent shell & Back Rim Arc (behind liquid)
      ctx.save();
      traceGlassPath();
      const glassAxisX = Math.cos(glassRad);
      const glassAxisY = Math.sin(glassRad);
      const emptyShellGrad = ctx.createLinearGradient(
        cx - glassAxisX * gWidth * 0.5,
        cy - glassAxisY * gWidth * 0.5,
        cx + glassAxisX * gWidth * 0.5,
        cy + glassAxisY * gWidth * 0.5
      );
      emptyShellGrad.addColorStop(0, 'rgba(255, 255, 255, 0.09)');
      emptyShellGrad.addColorStop(0.22, 'rgba(255, 255, 255, 0.02)');
      emptyShellGrad.addColorStop(0.78, 'rgba(255, 255, 255, 0.02)');
      emptyShellGrad.addColorStop(1, 'rgba(255, 255, 255, 0.1)');
      ctx.fillStyle = emptyShellGrad;
      ctx.fill();
      ctx.restore();

      const rimRy = 6.5 + (rotateGlass ? 0 : sim.glassPitch * 11);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(glassRad);
      ctx.translate(-cx, -cy);
      ctx.beginPath();
      ctx.ellipse(cx, gTop + 1, gWidth * 0.5, rimRy, 0, Math.PI, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();

      // CLIP STRICTLY INSIDE GLASS WALLS
      ctx.save();
      traceGlassPath();
      ctx.clip();

      // 2. Golden Translucent Beer Body
      if (sim.internalFill > 0.002) {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(surfPoints[0].x, surfPoints[0].y);
        for (let i = 1; i < surfPoints.length; i++) {
          const prev = surfPoints[i - 1];
          const curr = surfPoints[i];
          ctx.quadraticCurveTo(prev.x, prev.y, (prev.x + curr.x) * 0.5, (prev.y + curr.y) * 0.5);
        }
        const lastS = surfPoints[surfPoints.length - 1];
        ctx.lineTo(lastS.x, lastS.y);
        ctx.lineTo(lastS.x + gx * deepExt, lastS.y + gy * deepExt);
        ctx.lineTo(surfPoints[0].x + gx * deepExt, surfPoints[0].y + gy * deepExt);
        ctx.closePath();

        const liqGrad = ctx.createLinearGradient(
          cx - gx * gHeight * 0.42,
          cy - gy * gHeight * 0.42,
          cx + gx * gHeight * 0.5,
          cy + gy * gHeight * 0.5
        );
        liqGrad.addColorStop(0, '#FFE066');
        liqGrad.addColorStop(0.35, '#F4AA14');
        liqGrad.addColorStop(0.75, '#C86D05');
        liqGrad.addColorStop(1, '#8D4302');
        ctx.fillStyle = liqGrad;
        ctx.fill();

        // Cylindrical glass refraction gradient aligned strictly with the glass walls
        const cylGrad = ctx.createLinearGradient(
          cx - glassAxisX * gWidth * 0.5,
          cy - glassAxisY * gWidth * 0.5,
          cx + glassAxisX * gWidth * 0.5,
          cy + glassAxisY * gWidth * 0.5
        );
        cylGrad.addColorStop(0, 'rgba(92, 40, 2, 0.72)');
        cylGrad.addColorStop(0.16, 'rgba(0, 0, 0, 0)');
        cylGrad.addColorStop(0.5, 'rgba(255, 245, 195, 0.24)');
        cylGrad.addColorStop(0.84, 'rgba(0, 0, 0, 0)');
        cylGrad.addColorStop(1, 'rgba(92, 40, 2, 0.72)');
        ctx.fillStyle = cylGrad;
        ctx.fill();
        ctx.restore();

        // 3. Continuous Rising Gas Bubbles + Nucleation Columns (rise against true gravity!)
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(surfPoints[0].x, surfPoints[0].y);
        for (let i = 1; i < surfPoints.length; i++) {
          ctx.lineTo(surfPoints[i].x, surfPoints[i].y);
        }
        ctx.lineTo(lastS.x + gx * deepExt, lastS.y + gy * deepExt);
        ctx.lineTo(surfPoints[0].x + gx * deepExt, surfPoints[0].y + gy * deepExt);
        ctx.closePath();
        ctx.clip();

        const bubbleSpeedMult = 1 + sim.shakeEnergy * 1.3 + flowRate * 0.65;
        for (let i = 0; i < sim.bubbles.length; i++) {
          const b = sim.bubbles[i];
          b.wobblePhase += frameDt * 3.4;
          const wobble = Math.sin(b.wobblePhase) * b.wobbleAmp * frameDt;

          b.x += -pureGx * b.speed * bubbleSpeedMult * frameDt + pureTx * wobble;
          b.y += -pureGy * b.speed * bubbleSpeedMult * frameDt + pureTy * wobble;

          const bDepth = (b.x - cx) * gx + (b.y - cy) * gy;
          const outOfBounds =
            bDepth < surfaceDepth + 4 ||
            b.x < cx - span * 1.1 ||
            b.x > cx + span * 1.1 ||
            b.y < cy - deepExt ||
            b.y > cy + deepExt;

          if (outOfBounds) {
            let placed = false;
            if (b.columnAnchor !== null && sim.internalFill > 0.14) {
              const anchorX = cx + b.columnAnchor * gWidth * 0.56 + (Math.random() - 0.5) * 4;
              const anchorY = gTop + gHeight - 24 - Math.random() * 14;
              const pt = rotatePoint({ x: anchorX, y: anchorY }, cx, cy, glassRad);
              if (depthOf(pt) > surfaceDepth + 10) {
                b.x = pt.x;
                b.y = pt.y;
                placed = true;
              }
            }
            if (!placed) {
              const randSpan = (Math.random() - 0.5) * gWidth * 0.72;
              const bottomDepth = Math.min(maxD - 14, surfaceDepth + 20 + Math.random() * Math.max(22, maxD - surfaceDepth - 28));
              b.x = cx + gx * bottomDepth + tx * randSpan;
              b.y = cy + gy * bottomDepth + ty * randSpan;
            }
            b.r = b.columnAnchor !== null ? 0.75 + Math.random() * 1.35 : 0.7 + Math.random() * 2.3;
          }

          ctx.beginPath();
          ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(255, 250, 224, ${b.alpha})`;
          ctx.fill();

          if (b.r > 1.7) {
            ctx.beginPath();
            ctx.arc(b.x - b.r * 0.3, b.y - b.r * 0.3, b.r * 0.35, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
            ctx.fill();
          }
        }
        ctx.restore();

        // 4. Creamy White Foam Head coupled dynamically to waves & thickness deformation
        const baseFoamH =
          gHeight *
          0.11 *
          sim.foamRatio *
          (0.38 + 0.62 * Math.min(1, sim.internalFill * 3.0)) *
          (1 + sim.shakeEnergy * 0.42);

        if (baseFoamH > 3) {
          ctx.save();
          const foamTopPts: Point[] = [];
          for (let i = 0; i < surfPoints.length; i++) {
            const p = surfPoints[i];
            const prevOff = sim.waveOffsets[Math.max(0, i - 1)];
            const nextOff = sim.waveOffsets[Math.min(WAVE_COUNT - 1, i + 1)];
            const waveSlope = (nextOff - prevOff) / 14;
            const pillow = Math.sin(i * 0.75 + now * 0.0014) * 3.0 + Math.cos(i * 1.65) * 1.6;
            // Foam compresses slightly on steep crests and pools softly in troughs
            const localH = Math.max(4, baseFoamH * (1 - waveSlope * 0.12) + pillow);
            foamTopPts.push({
              x: p.x - gx * localH,
              y: p.y - gy * localH,
            });
          }

          ctx.beginPath();
          ctx.moveTo(surfPoints[0].x, surfPoints[0].y);
          for (let i = 1; i < surfPoints.length; i++) {
            const prev = surfPoints[i - 1];
            const curr = surfPoints[i];
            ctx.quadraticCurveTo(prev.x, prev.y, (prev.x + curr.x) * 0.5, (prev.y + curr.y) * 0.5);
          }
          ctx.lineTo(lastS.x, lastS.y);
          const lastTop = foamTopPts[foamTopPts.length - 1];
          ctx.lineTo(lastTop.x, lastTop.y);

          for (let i = foamTopPts.length - 2; i >= 0; i--) {
            const prev = foamTopPts[i + 1];
            const curr = foamTopPts[i];
            ctx.quadraticCurveTo(prev.x, prev.y, (prev.x + curr.x) * 0.5, (prev.y + curr.y) * 0.5);
          }
          ctx.lineTo(foamTopPts[0].x, foamTopPts[0].y);
          ctx.closePath();

          const foamGrad = ctx.createLinearGradient(
            cx + gx * (surfaceDepth - baseFoamH),
            cy + gy * (surfaceDepth - baseFoamH),
            cx + gx * surfaceDepth,
            cy + gy * surfaceDepth
          );
          foamGrad.addColorStop(0, '#FFFFFF');
          foamGrad.addColorStop(0.62, '#FCF6E6');
          foamGrad.addColorStop(1, '#ECD4A2');
          ctx.fillStyle = foamGrad;
          ctx.fill();

          ctx.strokeStyle = 'rgba(255, 248, 225, 0.55)';
          ctx.lineWidth = 1.4;
          ctx.stroke();

          ctx.clip();
          ctx.fillStyle = 'rgba(218, 185, 130, 0.16)';
          for (let i = 0; i < 42; i++) {
            const idx = Math.floor((i * 5 + 2) % WAVE_COUNT);
            const base = surfPoints[idx];
            const depthRatio = ((i * 19) % 100) / 100;
            const fx = base.x - gx * (baseFoamH * depthRatio * 0.85);
            const fy = base.y - gy * (baseFoamH * depthRatio * 0.85);
            const fr = 1.4 + (i % 4) * 1.05;
            ctx.beginPath();
            ctx.arc(fx, fy, fr, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }
      }

      // 5. Internal Micro-Splash Droplets (strictly clipped inside glass walls!)
      for (let i = sim.splashDrops.length - 1; i >= 0; i--) {
        const d = sim.splashDrops[i];
        d.vx += pureGx * 360 * frameDt;
        d.vy += pureGy * 360 * frameDt;
        d.x += d.vx * frameDt;
        d.y += d.vy * frameDt;
        d.alpha -= frameDt * 0.9;

        const dDepth = (d.x - cx) * gx + (d.y - cy) * gy;
        if (d.alpha <= 0.05 || dDepth >= surfaceDepth - 2) {
          sim.splashDrops.splice(i, 1);
          continue;
        }
        ctx.beginPath();
        ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
        ctx.fillStyle = d.isFoam
          ? `rgba(255, 250, 235, ${d.alpha})`
          : `rgba(248, 185, 38, ${d.alpha})`;
        ctx.fill();
      }

      // 6. Empty Glass Animation
      if (sim.wasEmpty) {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(glassRad);
        ctx.translate(-cx, -cy);

        const puddleAlpha = 0.55 - sim.emptyAnim * 0.15;
        const puddleGrad = ctx.createLinearGradient(0, gTop + gHeight - 28, 0, gTop + gHeight - 10);
        puddleGrad.addColorStop(0, `rgba(244, 174, 24, ${puddleAlpha})`);
        puddleGrad.addColorStop(1, `rgba(180, 95, 5, ${puddleAlpha * 0.7})`);
        ctx.fillStyle = puddleGrad;
        ctx.beginPath();
        ctx.ellipse(cx, gTop + gHeight - 17, gWidth * 0.24, 4.5, 0, 0, Math.PI * 2);
        ctx.fill();

        if (sim.emptyAnim < 0.95) {
          const sweepX = gLeft - gWidth * 0.4 + sim.emptyAnim * gWidth * 1.8;
          const sheenGrad = ctx.createLinearGradient(sweepX - 35, gTop, sweepX + 35, gTop + gHeight * 0.4);
          sheenGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
          sheenGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.18)');
          sheenGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
          ctx.fillStyle = sheenGrad;
          ctx.fillRect(gLeft, gTop, gWidth, gHeight);
        }
        ctx.restore();
      }

      // 7. Pouring Stream when Refilling (aligned with glass opening + subtle splash drops)
      if (sim.isPouring && sim.pourAnim < 0.92) {
        const rimCenter = rotatePoint({ x: cx, y: gTop }, cx, cy, glassRad);
        const streamX = rimCenter.x;
        const streamTop = Math.max(0, rimCenter.y - 2);
        const streamBot = Math.max(streamTop + 14, cy + gy * surfaceDepth);
        const streamW = 11 + Math.sin(now * 0.03) * 2.0;
        const streamGrad = ctx.createLinearGradient(streamX - streamW, 0, streamX + streamW, 0);
        streamGrad.addColorStop(0, '#C86D05');
        streamGrad.addColorStop(0.5, '#FFF5CC');
        streamGrad.addColorStop(1, '#E99B10');
        ctx.save();
        ctx.globalAlpha = Math.min(1, (0.92 - sim.pourAnim) * 4);
        ctx.fillStyle = streamGrad;
        ctx.beginPath();
        ctx.moveTo(streamX - streamW * 0.55, streamTop);
        ctx.lineTo(streamX + streamW * 0.55, streamTop);
        ctx.lineTo(streamX + streamW * 0.9, streamBot);
        ctx.lineTo(streamX - streamW * 0.9, streamBot);
        ctx.closePath();
        ctx.fill();
        ctx.restore();

        if (now - sim.lastSplashTime > 120 && sim.splashDrops.length < 18) {
          sim.lastSplashTime = now;
          sim.splashDrops.push({
            x: streamX + (Math.random() - 0.5) * streamW,
            y: streamBot - 4,
            vx: -pureGx * (40 + Math.random() * 45) + pureTx * (Math.random() - 0.5) * 65,
            vy: -pureGy * (40 + Math.random() * 45) + pureTy * (Math.random() - 0.5) * 65,
            r: 1.5 + Math.random() * 1.6,
            alpha: 0.78,
            isFoam: Math.random() > 0.35,
          });
        }
      }

      // 8. Foam Lacing & Clink Flash (rotate with glass)
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(glassRad);
      ctx.translate(-cx, -cy);

      for (let i = sim.lacing.length - 1; i >= 0; i--) {
        const lace = sim.lacing[i];
        lace.ny += frameDt * (sim.wasEmpty ? 0.015 : 0.004);
        lace.alpha -= frameDt * 0.02;
        if (lace.alpha <= 0.01 || lace.ny > 0.92) {
          sim.lacing.splice(i, 1);
          continue;
        }
        const lx = gLeft + lace.nx * gWidth;
        const ly = gTop + lace.ny * gHeight;
        ctx.save();
        ctx.translate(lx, ly);
        ctx.rotate(lace.rotation);
        ctx.fillStyle = '#FDF6E6';
        ctx.globalAlpha = lace.alpha;
        ctx.beginPath();
        ctx.ellipse(0, 0, lace.rx, lace.ry, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      if (sim.clinkFlash > 0) {
        ctx.save();
        ctx.globalAlpha = sim.clinkFlash * 0.35;
        const flashGrad = ctx.createRadialGradient(
          gLeft + gWidth * 0.78,
          gTop + gHeight * 0.22,
          4,
          gLeft + gWidth * 0.78,
          gTop + gHeight * 0.22,
          gWidth * 0.75
        );
        flashGrad.addColorStop(0, '#FFFFFF');
        flashGrad.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = flashGrad;
        ctx.fillRect(gLeft, gTop, gWidth, gHeight);
        ctx.restore();
      }
      ctx.restore();

      ctx.restore(); // End glass interior clip

      // 9. Glass Outline, Specular Reflections & Exterior Condensation (rotate with glass!)
      ctx.save();
      traceGlassPath();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
      ctx.lineWidth = 2;
      ctx.stroke();

      traceGlassPath();
      ctx.clip();

      ctx.translate(cx, cy);
      ctx.rotate(glassRad);
      ctx.translate(-cx, -cy);

      const mistGrad = ctx.createLinearGradient(0, gTop + gHeight * 0.3, 0, gTop + gHeight);
      mistGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
      mistGrad.addColorStop(0.55, 'rgba(235, 245, 255, 0.04)');
      mistGrad.addColorStop(1, 'rgba(235, 245, 255, 0.08)');
      ctx.fillStyle = mistGrad;
      ctx.fillRect(gLeft, gTop, gWidth, gHeight);

      const gleamGrad = ctx.createLinearGradient(gLeft, gTop, gLeft + gWidth * 0.25, gTop);
      gleamGrad.addColorStop(0, 'rgba(255, 255, 255, 0.02)');
      gleamGrad.addColorStop(0.45, 'rgba(255, 255, 255, 0.2)');
      gleamGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = gleamGrad;
      ctx.fillRect(gLeft + gWidth * 0.06, gTop, gWidth * 0.17, gHeight);

      ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
      ctx.fillRect(gLeft + gWidth * 0.86, gTop, gWidth * 0.035, gHeight);

      const baseH = 18;
      const baseGrad = ctx.createLinearGradient(0, gTop + gHeight - baseH, 0, gTop + gHeight);
      baseGrad.addColorStop(0, 'rgba(255, 255, 255, 0.04)');
      baseGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.24)');
      baseGrad.addColorStop(1, 'rgba(255, 255, 255, 0.12)');
      ctx.fillStyle = baseGrad;
      ctx.fillRect(gLeft, gTop + gHeight - baseH, gWidth, baseH);

      for (const drop of sim.condensation) {
        if (drop.isDrip) {
          drop.ny += drop.dripSpeed * frameDt * Math.max(0.25, pureGy);
          drop.nx += drop.dripSpeed * frameDt * pureGx * 0.7;
          drop.trail = Math.min(28, drop.trail + frameDt * 5.5);
          if (drop.ny > 0.94 || drop.nx < 0.06 || drop.nx > 0.94) {
            drop.ny = 0.1 + Math.random() * 0.24;
            drop.nx = 0.12 + Math.random() * 0.76;
            drop.trail = 0;
          }
        }
        const dx = gLeft + drop.nx * gWidth;
        const dy = gTop + drop.ny * gHeight;

        if (drop.isDrip && drop.trail > 2) {
          ctx.beginPath();
          ctx.moveTo(dx, dy);
          ctx.lineTo(dx, dy - drop.trail);
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
          ctx.lineWidth = drop.r * 0.65;
          ctx.lineCap = 'round';
          ctx.stroke();
        }

        ctx.beginPath();
        ctx.arc(dx + 0.5, dy + 0.8, drop.r * 1.05, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(0, 0, 0, ${drop.alpha * 0.35})`;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(dx, dy, drop.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255, 255, 255, ${drop.alpha * 0.5})`;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(dx - drop.r * 0.3, dy - drop.r * 0.3, drop.r * 0.38, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255, 255, 255, ${Math.min(0.92, drop.alpha + 0.32)})`;
        ctx.fill();
      }
      ctx.restore();

      // 10. Foreground 3D Elliptical Glass Rim Arc (pairs with back arc drawn behind liquid)
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(glassRad);
      ctx.translate(-cx, -cy);
      ctx.beginPath();
      ctx.ellipse(cx, gTop + 1, gWidth * 0.5, rimRy, 0, 0, Math.PI);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.44)';
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.restore();

      // 11. Realistic Parabolic Pouring-Out Stream anchored to the wet rim lip (Computer mode)
      if (rotateGlass && flowRate > 0.015 && sim.internalFill > 0.002) {
        const rimSpanDepth = Math.max(1, lowerRimDepth - upperRimDepth);
        const rawSubmerged = (lowerRimDepth - surfaceDepth) / rimSpanDepth;
        const fillTaper = Math.min(1, sim.internalFill * 14);
        const submergedFrac = Math.max(0.05, Math.min(0.46, rawSubmerged)) * fillTaper;

        const lipOuter: Point = lowerRimPoint;
        const lipInner: Point = {
          x: lowerRimPoint.x + (upperRimPoint.x - lowerRimPoint.x) * submergedFrac,
          y: lowerRimPoint.y + (upperRimPoint.y - lowerRimPoint.y) * submergedFrac,
        };

        const lipLen = Math.max(4, Math.hypot(lipOuter.x - lipInner.x, lipOuter.y - lipInner.y));
        const sign = pouringRight ? 1 : -1;
        const tiltRadAbs = Math.abs(glassRad);
        const horzThrow =
          sign *
          (14 + flowRate * 46) *
          Math.max(0.18, Math.cos(Math.max(0, tiltRadAbs - Math.PI * 0.28) * 0.75));
        const dropHeight = Math.max(140, H - lipOuter.y + 45);

        const steps = 18;
        const outerPts: Point[] = [];
        const innerPts: Point[] = [];
        for (let i = 0; i <= steps; i++) {
          const s = i / steps;
          const xArc = horzThrow * (s * 1.12 - s * s * 0.18);
          const yArc = dropHeight * (0.26 * s + 0.74 * s * s);

          const outerX = lipOuter.x + xArc;
          const outerY = lipOuter.y + yArc;

          const ripple = s > 0.05 ? Math.sin(s * 12 - now * 0.024) * (1.2 + flowRate * 1.8) * s : 0;
          const streamW = Math.max(3.2, (lipLen * 0.9) / (1 + s * 2.3)) + ripple;
          const taperBlend = Math.min(1, s * 2.5);

          const innerFreeX = lipInner.x + xArc * 1.1;
          const innerFreeY = lipInner.y + yArc;
          const innerX = innerFreeX * (1 - taperBlend) + (outerX - sign * streamW) * taperBlend;
          const innerY = innerFreeY * (1 - taperBlend) + outerY * taperBlend;

          outerPts.push({ x: outerX, y: outerY });
          innerPts.push({ x: innerX, y: innerY });
        }

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(outerPts[0].x, outerPts[0].y);
        for (let i = 1; i < outerPts.length; i++) {
          const prev = outerPts[i - 1];
          const curr = outerPts[i];
          ctx.quadraticCurveTo(prev.x, prev.y, (prev.x + curr.x) * 0.5, (prev.y + curr.y) * 0.5);
        }
        ctx.lineTo(outerPts[steps].x, outerPts[steps].y);
        ctx.lineTo(innerPts[steps].x, innerPts[steps].y);
        for (let i = steps - 1; i >= 0; i--) {
          const prev = innerPts[i + 1];
          const curr = innerPts[i];
          ctx.quadraticCurveTo(prev.x, prev.y, (prev.x + curr.x) * 0.5, (prev.y + curr.y) * 0.5);
        }
        ctx.closePath();

        const pourGrad = ctx.createLinearGradient(
          lipInner.x,
          lipInner.y,
          lipOuter.x + horzThrow * 0.45,
          lipOuter.y + dropHeight * 0.45
        );
        pourGrad.addColorStop(0, '#FFF5C8');
        pourGrad.addColorStop(0.28, '#F6B926');
        pourGrad.addColorStop(0.7, '#D87E06');
        pourGrad.addColorStop(1, '#9E4B02');
        ctx.globalAlpha = Math.min(0.95, (0.58 + flowRate * 0.4) * fillTaper);
        ctx.fillStyle = pourGrad;
        ctx.fill();

        // Creamy foam ribbon on the upper inner lip edge of the pouring stream
        if (sim.foamRatio > 0.25) {
          ctx.beginPath();
          const foamLimit = Math.min(steps, 7);
          ctx.moveTo(innerPts[0].x, innerPts[0].y);
          for (let i = 1; i <= foamLimit; i++) {
            ctx.lineTo(innerPts[i].x, innerPts[i].y);
          }
          for (let i = foamLimit; i >= 0; i--) {
            const blendBack = 0.32 * (1 - i / foamLimit);
            ctx.lineTo(
              innerPts[i].x + (outerPts[i].x - innerPts[i].x) * blendBack,
              innerPts[i].y + (outerPts[i].y - innerPts[i].y) * blendBack
            );
          }
          ctx.closePath();
          ctx.fillStyle = 'rgba(255, 250, 232, 0.85)';
          ctx.fill();
        }
        ctx.restore();
      }

      ctx.restore();
      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const sim = simRef.current;
    sim.isDragging = true;
    sim.dragStartX = e.clientX;
    sim.dragStartY = e.clientY;
    sim.dragStartDeg = sim.glassAngleDeg;
    sim.dragMoved = false;
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const sim = simRef.current;
    if (!sim.isDragging) return;
    const dx = e.clientX - sim.dragStartX;
    const dy = e.clientY - sim.dragStartY;
    if (Math.hypot(dx, dy) > 6) {
      sim.dragMoved = true;
    }
    const nextDeg = Math.max(-115, Math.min(115, sim.dragStartDeg + dx * 0.45));
    const nextPitch =
      !propsRef.current.rotateGlassVisual && dy < -18 ? Math.min(1, (-dy - 18) / 140) : 0;
    propsRef.current.onManualDrag?.(nextDeg, nextPitch);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const sim = simRef.current;
    if (!sim.isDragging) return;
    sim.isDragging = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore release errors
    }
    if (!sim.dragMoved) {
      propsRef.current.onCanvasTap?.();
    } else {
      propsRef.current.onManualDrag?.(null, 0);
    }
  };

  return (
    <canvas
      ref={canvasRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      className="block h-full w-full touch-none select-none cursor-grab active:cursor-grabbing"
      aria-label="Copo de cerveja interativo"
    />
  );
};
