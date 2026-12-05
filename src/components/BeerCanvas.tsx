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

const WAVE_COUNT = 44;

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
    fillLevel,
    rotateGlassVisual,
    onFillChange,
    onDrinkingFlow,
    onManualDrag,
    onCanvasTap,
  };

  const simRef = useRef({
    currentAngleDeg: 0,
    angularVel: 0,
    currentPitch: 0,
    waveOffsets: new Float32Array(WAVE_COUNT),
    waveVels: new Float32Array(WAVE_COUNT),
    bubbles: [] as Bubble[],
    condensation: [] as CondensationDrop[],
    lacing: [] as LacingPatch[],
    pourAnim: 0,
    isPouring: false,
    clinkFlash: 0,
    shakeEnergy: 0,
    emptyAnim: 0,
    wasEmpty: false,
    lastFillForLace: fillLevel,
    isDragging: false,
    dragStartX: 0,
    dragStartY: 0,
    dragStartDeg: 0,
    dragMoved: false,
    internalFill: fillLevel,
    lastReportedFill: fillLevel,
    foamRatio: 1.0,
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
      for (let i = 0; i < WAVE_COUNT; i++) {
        sim.waveVels[i] += (Math.random() - 0.5) * 120;
      }
    }
  }, [pourTrigger]);

  useEffect(() => {
    if (shakeTrigger > 0) {
      const sim = simRef.current;
      sim.shakeEnergy = 1;
      sim.foamRatio = Math.min(1.4, sim.foamRatio + 0.32);
      for (let i = 0; i < WAVE_COUNT; i++) {
        sim.waveVels[i] += Math.sin(i * 0.7) * 210 + (Math.random() - 0.5) * 90;
      }
    }
  }, [shakeTrigger]);

  useEffect(() => {
    if (clinkTrigger > 0) {
      const sim = simRef.current;
      sim.clinkFlash = 1;
      for (let i = 0; i < WAVE_COUNT; i++) {
        sim.waveVels[i] += Math.cos(i * 0.9) * 95;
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

    const render = (now: number) => {
      const dt = Math.min(0.033, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      const {
        targetTiltDeg: targetDeg,
        pitchDrink: targetPitch,
        sloshAccel: extSlosh,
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

      if (sim.isPouring) {
        sim.pourAnim += dt * 0.82;
        const p = Math.min(1, sim.pourAnim);
        const eased = 1 - Math.pow(1 - p, 2.2);
        sim.internalFill = Math.max(sim.internalFill, 0.04 + eased * 0.84);
        for (let i = 0; i < WAVE_COUNT; i++) {
          const distCenter = Math.abs(i / (WAVE_COUNT - 1) - 0.5);
          sim.waveVels[i] += Math.sin(now * 0.02 + i) * (1 - distCenter) * 38 * dt * 60;
        }
        if (p >= 1) {
          sim.isPouring = false;
        }
      }

      // Smooth damped tilt using shortest angular difference (360-degree safe!)
      sim.currentPitch += (targetPitch - sim.currentPitch) * Math.min(1, dt * 8);

      const pitchVisualBoost = sim.currentPitch * (sim.currentAngleDeg >= 0 ? 12 : -12);
      const effectiveTargetDeg = targetDeg + pitchVisualBoost;
      const angleDiff = shortestAngleDiff(effectiveTargetDeg, sim.currentAngleDeg);
      const prevVel = sim.angularVel;
      sim.angularVel += angleDiff * 14 * dt;
      sim.angularVel *= Math.exp(-7.6 * dt);
      sim.currentAngleDeg += sim.angularVel * dt;

      const angularAccel = (sim.angularVel - prevVel) / dt;
      const angleRad = (sim.currentAngleDeg * Math.PI) / 180;

      // Coupled slosh wave dynamics driven by both angular acceleration & lateral hand movement
      const springK = 135;
      const spread = 0.25;
      const damping = 3.2;

      for (let i = 0; i < WAVE_COUNT; i++) {
        const normPos = i / (WAVE_COUNT - 1) - 0.5;
        sim.waveVels[i] += (angularAccel * 0.2 + extSlosh * 12) * normPos * dt;
        const force = -springK * sim.waveOffsets[i];
        sim.waveVels[i] += force * dt;
        sim.waveVels[i] *= Math.exp(-damping * dt);
        sim.waveOffsets[i] += sim.waveVels[i] * dt;
      }

      for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < WAVE_COUNT; i++) {
          if (i > 0) {
            const dL = spread * (sim.waveOffsets[i] - sim.waveOffsets[i - 1]);
            sim.waveVels[i - 1] += dL * 44 * dt;
          }
          if (i < WAVE_COUNT - 1) {
            const dR = spread * (sim.waveOffsets[i] - sim.waveOffsets[i + 1]);
            sim.waveVels[i + 1] += dR * 44 * dt;
          }
        }
      }

      for (let i = 0; i < WAVE_COUNT; i++) {
        sim.waveOffsets[i] = Math.max(-34, Math.min(34, sim.waveOffsets[i]));
      }

      // Sculpted pint glass centered prominently
      const gHeight = Math.min(H * 0.74, 560);
      const gWidth = Math.min(W * 0.76, gHeight * 0.54);
      const cx = W * 0.5;
      const gTop = (H - gHeight) * 0.48;
      const gLeft = cx - gWidth * 0.5;
      const cy = gTop + gHeight * 0.5;

      const uprightPoly = buildPintPolygon(cx, gTop, gWidth, gHeight);
      const glassPoly = rotateGlass
        ? uprightPoly.map((p) => rotatePoint(p, cx, cy, angleRad))
        : uprightPoly;

      const gx = rotateGlass ? 0 : Math.sin(angleRad);
      const gy = rotateGlass ? 1 : Math.cos(angleRad);
      const tx = gy;
      const ty = -gx;

      // When user tips backward toward mouth, liquid visibly surges toward the upper rim
      const apparentFill =
        sim.internalFill <= 0.002
          ? 0
          : Math.min(0.98, sim.internalFill + sim.currentPitch * (0.98 - sim.internalFill));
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

      // Drinking physics: requires deliberate tilt (> 32 deg sideways reaching rim, or backward mouth tilt)
      const topLeftDepth = depthOf(glassPoly[0]);
      const topRightDepth = depthOf(glassPoly[1]);
      const tiltAbs = Math.abs(((sim.currentAngleDeg + 180) % 360) - 180);
      const signedAngle = ((sim.currentAngleDeg + 540) % 360) - 180;

      let activeRimPoint: Point | null = null;
      let activeRimDepth = Infinity;
      if (signedAngle > 18) {
        activeRimPoint = glassPoly[1];
        activeRimDepth = topRightDepth;
      } else if (signedAngle < -18) {
        activeRimPoint = glassPoly[0];
        activeRimDepth = topLeftDepth;
      }

      let flowRate = 0;
      if (!sim.isPouring && sim.internalFill > 0.002) {
        if (activeRimPoint && surfaceDepth <= activeRimDepth + 4 && tiltAbs > 32) {
          const immersion = Math.max(0, (activeRimDepth + 4 - surfaceDepth) / Math.max(115, gHeight * 0.34));
          const tiltFactor = Math.min(1, (tiltAbs - 32) / 62);
          flowRate = Math.min(1, Math.max(0.08, immersion * 0.85 + tiltFactor * 0.58));
        }
        if (sim.currentPitch > 0.24 && apparentFill >= 0.68) {
          const pitchFlow = Math.min(1, ((sim.currentPitch - 0.22) / 0.68) * 0.92);
          flowRate = Math.max(flowRate, pitchFlow);
        }
      }

      if (flowRate > 0.01 && sim.internalFill > 0) {
        const drainAmount = flowRate * 0.22 * dt;
        sim.internalFill = Math.max(0, sim.internalFill - drainAmount);
        sim.foamRatio = Math.max(0.45, sim.foamRatio - flowRate * 0.07 * dt);
        const rimSide = signedAngle >= 0 ? WAVE_COUNT - 3 : 2;
        sim.waveVels[rimSide] += (Math.random() - 0.5) * 36 * flowRate;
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
        sim.emptyAnim = Math.min(1, sim.emptyAnim + dt * 0.55);
      }

      if (Math.abs(sim.internalFill - sim.lastReportedFill) > 0.006 || (sim.internalFill === 0 && sim.lastReportedFill !== 0)) {
        sim.lastReportedFill = sim.internalFill;
        emitFill(sim.internalFill);
      }
      emitFlow(flowRate);

      // Lacing on glass walls as level drops
      if (sim.lastFillForLace - sim.internalFill > 0.028 && sim.internalFill > 0.04) {
        sim.lastFillForLace = sim.internalFill;
        if (sim.lacing.length < 36) {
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

      sim.shakeEnergy = Math.max(0, sim.shakeEnergy - dt * 0.45);
      sim.clinkFlash = Math.max(0, sim.clinkFlash - dt * 2.2);

      // 1. Warm backlit golden glow behind glass
      const glowAlpha = 0.06 + sim.internalFill * 0.28;
      const aura = ctx.createRadialGradient(cx, cy, gWidth * 0.08, cx, cy, gHeight * 0.85);
      aura.addColorStop(0, `rgba(245, 174, 24, ${glowAlpha})`);
      aura.addColorStop(0.55, `rgba(180, 95, 8, ${glowAlpha * 0.4})`);
      aura.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = aura;
      ctx.fillRect(0, 0, W, H);

      // Bar reflection beneath glass
      const tableY = gTop + gHeight + 12;
      const tableRef = ctx.createRadialGradient(cx, tableY, 4, cx, tableY, gWidth * 0.55);
      tableRef.addColorStop(0, `rgba(245, 180, 40, ${0.08 + sim.internalFill * 0.16})`);
      tableRef.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = tableRef;
      ctx.fillRect(cx - gWidth * 0.65, tableY - 22, gWidth * 1.3, 44);

      // Pouring stream out of tilted rim in Computer mode
      if (rotateGlass && flowRate > 0.03 && activeRimPoint) {
        ctx.save();
        const streamX = activeRimPoint.x;
        const streamY = activeRimPoint.y;
        const streamW = 4 + flowRate * 8;
        const streamLen = H - streamY + 20;
        const outGrad = ctx.createLinearGradient(streamX - streamW, streamY, streamX + streamW, streamY);
        outGrad.addColorStop(0, '#A55703');
        outGrad.addColorStop(0.45, '#FFE066');
        outGrad.addColorStop(0.75, '#FFF8DC');
        outGrad.addColorStop(1, '#D8830A');

        ctx.globalAlpha = Math.min(0.92, 0.45 + flowRate * 0.55);
        ctx.fillStyle = outGrad;
        ctx.beginPath();
        ctx.moveTo(streamX - streamW * 0.5, streamY);
        ctx.lineTo(streamX + streamW * 0.5, streamY);
        ctx.quadraticCurveTo(
          streamX + streamW * 0.7 + Math.sin(now * 0.025) * 2.5,
          streamY + streamLen * 0.5,
          streamX + streamW * 0.25,
          streamY + streamLen
        );
        ctx.lineTo(streamX - streamW * 0.25, streamY + streamLen);
        ctx.quadraticCurveTo(
          streamX - streamW * 0.7 + Math.cos(now * 0.022) * 2.5,
          streamY + streamLen * 0.5,
          streamX - streamW * 0.5,
          streamY
        );
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      const traceGlassPath = () => {
        ctx.beginPath();
        ctx.moveTo(glassPoly[0].x, glassPoly[0].y);
        for (let i = 1; i < glassPoly.length; i++) {
          ctx.lineTo(glassPoly[i].x, glassPoly[i].y);
        }
        ctx.closePath();
      };

      // Glass interior empty shell
      ctx.save();
      traceGlassPath();
      const emptyShellGrad = ctx.createLinearGradient(gLeft, gTop, gLeft + gWidth, gTop);
      emptyShellGrad.addColorStop(0, 'rgba(255, 255, 255, 0.09)');
      emptyShellGrad.addColorStop(0.22, 'rgba(255, 255, 255, 0.02)');
      emptyShellGrad.addColorStop(0.78, 'rgba(255, 255, 255, 0.02)');
      emptyShellGrad.addColorStop(1, 'rgba(255, 255, 255, 0.1)');
      ctx.fillStyle = emptyShellGrad;
      ctx.fill();
      ctx.restore();

      // CLIP INSIDE GLASS FOR LIQUID, BUBBLES, FOAM, AND LACING
      ctx.save();
      traceGlassPath();
      ctx.clip();

      // Compute tight surface span across the glass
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

        const cylGrad = ctx.createLinearGradient(gLeft, cy, gLeft + gWidth, cy);
        cylGrad.addColorStop(0, 'rgba(92, 40, 2, 0.72)');
        cylGrad.addColorStop(0.16, 'rgba(0, 0, 0, 0)');
        cylGrad.addColorStop(0.5, 'rgba(255, 245, 195, 0.24)');
        cylGrad.addColorStop(0.84, 'rgba(0, 0, 0, 0)');
        cylGrad.addColorStop(1, 'rgba(92, 40, 2, 0.72)');
        ctx.fillStyle = cylGrad;
        ctx.fill();
        ctx.restore();

        // 3. Rising Gas Bubbles + Nucleation Columns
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
          b.wobblePhase += dt * 3.4;
          const wobble = Math.sin(b.wobblePhase) * b.wobbleAmp * dt;

          b.x += -gx * b.speed * bubbleSpeedMult * dt + tx * wobble;
          b.y += -gy * b.speed * bubbleSpeedMult * dt + ty * wobble;

          const bDepth = (b.x - cx) * gx + (b.y - cy) * gy;
          const outOfBounds =
            bDepth < surfaceDepth + 4 ||
            b.x < cx - span * 1.1 ||
            b.x > cx + span * 1.1 ||
            b.y < cy - deepExt ||
            b.y > cy + deepExt;

          if (outOfBounds) {
            if (b.columnAnchor !== null) {
              // Respawn tightly at glass bottom nucleation site
              const anchorX = cx + b.columnAnchor * gWidth * 0.6 + (Math.random() - 0.5) * 4;
              const anchorY = gTop + gHeight - 24 - Math.random() * 14;
              const pt = rotateGlass ? rotatePoint({ x: anchorX, y: anchorY }, cx, cy, angleRad) : { x: anchorX, y: anchorY };
              b.x = pt.x;
              b.y = pt.y;
            } else {
              const randSpan = (Math.random() - 0.5) * gWidth * 0.78;
              const bottomDepth = Math.min(maxD - 14, surfaceDepth + 22 + Math.random() * Math.max(24, maxD - surfaceDepth - 30));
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

        // 4. Creamy White Foam Head + Bright Liquid-Foam Meniscus
        const baseFoamH =
          gHeight *
          0.11 *
          sim.foamRatio *
          (0.38 + 0.62 * Math.min(1, sim.internalFill * 3.0)) *
          (1 + sim.shakeEnergy * 0.45);

        if (baseFoamH > 3) {
          ctx.save();
          const foamTopPts: Point[] = [];
          for (let i = 0; i < surfPoints.length; i++) {
            const p = surfPoints[i];
            const pillow = Math.sin(i * 0.75 + now * 0.0014) * 3.2 + Math.cos(i * 1.65) * 1.8;
            const localH = Math.max(4, baseFoamH + pillow);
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

          // Subtle meniscus rim highlight where beer meets foam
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

      // 5. Empty Glass Animation
      if (sim.wasEmpty) {
        ctx.save();
        if (rotateGlass) {
          ctx.translate(cx, cy);
          ctx.rotate(angleRad);
          ctx.translate(-cx, -cy);
        }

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

      // 6. Pouring Stream when Refilling
      if (sim.isPouring && sim.pourAnim < 0.92) {
        const streamX = cx;
        const streamTop = 0;
        const streamBot = cy + gy * surfaceDepth;
        const streamW = 12 + Math.sin(now * 0.03) * 2.2;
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
      }

      // 7. Foam Lacing & Clink Flash
      ctx.save();
      if (rotateGlass) {
        ctx.translate(cx, cy);
        ctx.rotate(angleRad);
        ctx.translate(-cx, -cy);
      }

      for (let i = sim.lacing.length - 1; i >= 0; i--) {
        const lace = sim.lacing[i];
        lace.ny += dt * (sim.wasEmpty ? 0.015 : 0.004);
        lace.alpha -= dt * 0.02;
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

      // 8. Glass Outline, Specular Reflections & Exterior Condensation
      ctx.save();
      traceGlassPath();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
      ctx.lineWidth = 2;
      ctx.stroke();

      traceGlassPath();
      ctx.clip();

      if (rotateGlass) {
        ctx.translate(cx, cy);
        ctx.rotate(angleRad);
        ctx.translate(-cx, -cy);
      }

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
          drop.ny += drop.dripSpeed * dt * Math.max(0.25, gy);
          drop.nx += drop.dripSpeed * dt * gx * 0.7;
          drop.trail = Math.min(28, drop.trail + dt * 5.5);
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

      // 3D Elliptical Glass Rim
      ctx.save();
      if (rotateGlass) {
        ctx.translate(cx, cy);
        ctx.rotate(angleRad);
        ctx.translate(-cx, -cy);
      }
      ctx.beginPath();
      ctx.ellipse(cx, gTop + 1, gWidth * 0.5, 6.5, 0, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.38)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.restore();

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
    sim.dragStartDeg = sim.currentAngleDeg;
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
    const nextPitch = dy < -18 ? Math.min(1, (-dy - 18) / 140) : 0;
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
