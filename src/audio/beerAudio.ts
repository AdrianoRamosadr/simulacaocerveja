class BeerAudioEngine {
  private ctx: AudioContext | null = null;
  private muted = false;
  private noiseBuffer: AudioBuffer | null = null;

  private gulpGain: GainNode | null = null;
  private gulpFilter: BiquadFilterNode | null = null;
  private gulpLfo: OscillatorNode | null = null;
  private gulpLfoGain: GainNode | null = null;
  private gulpSource: AudioBufferSourceNode | null = null;
  private isGulpInitialized = false;
  private lastFlowRate = 0;

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    if (!this.noiseBuffer && this.ctx) {
      this.noiseBuffer = this.createNoiseBuffer(this.ctx);
    }
    return this.ctx;
  }

  private createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const bufferSize = ctx.sampleRate * 2;
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < bufferSize; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.96300 * b1 + white * 0.2965164;
      b2 = 0.57000 * b2 + white * 1.0526913;
      data[i] = (b0 + b1 + b2 + white * 0.1848) * 0.16;
    }
    return buffer;
  }

  public unlock(): void {
    this.ensureContext();
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted && this.gulpGain && this.ctx) {
      this.gulpGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.04);
    }
  }

  public playPour(): void {
    if (this.muted) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.noiseBuffer) return;

    const now = ctx.currentTime;
    const duration = 1.15;

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(520, now);
    filter.frequency.exponentialRampToValueAtTime(2200, now + duration * 0.75);
    filter.frequency.exponentialRampToValueAtTime(3400, now + duration);
    filter.Q.value = 1.4;

    const fizzFilter = ctx.createBiquadFilter();
    fizzFilter.type = 'highpass';
    fizzFilter.frequency.setValueAtTime(3200, now);

    const fizzSrc = ctx.createBufferSource();
    fizzSrc.buffer = this.noiseBuffer;
    fizzSrc.loop = true;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.24, now + 0.15);
    gain.gain.setValueAtTime(0.22, now + duration * 0.7);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    const fizzGain = ctx.createGain();
    fizzGain.gain.setValueAtTime(0.001, now);
    fizzGain.gain.linearRampToValueAtTime(0.11, now + 0.35);
    fizzGain.gain.exponentialRampToValueAtTime(0.001, now + duration + 0.25);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    fizzSrc.connect(fizzFilter);
    fizzFilter.connect(fizzGain);
    fizzGain.connect(ctx.destination);

    src.start(now);
    src.stop(now + duration);
    fizzSrc.start(now);
    fizzSrc.stop(now + duration + 0.3);
  }

  public playClink(): void {
    if (this.muted) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const partials = [
      { freq: 1180, amp: 0.16, decay: 0.55 },
      { freq: 2490, amp: 0.12, decay: 0.42 },
      { freq: 4120, amp: 0.08, decay: 0.26 },
      { freq: 5890, amp: 0.04, decay: 0.16 },
    ];

    partials.forEach(({ freq, amp, decay }) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.994, now + decay);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(amp, now + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + decay);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + decay + 0.05);
    });
  }

  public playShakeFizz(): void {
    if (this.muted) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.noiseBuffer) return;

    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(2800, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.14, now + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.48);

    src.connect(hp);
    hp.connect(gain);
    gain.connect(ctx.destination);
    src.start(now);
    src.stop(now + 0.5);
  }

  public playFinish(): void {
    if (this.muted) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.noiseBuffer) return;

    const now = ctx.currentTime;
    // Gentle refreshing sigh + glass set down tap
    const tapOsc = ctx.createOscillator();
    const tapGain = ctx.createGain();
    tapOsc.type = 'triangle';
    tapOsc.frequency.setValueAtTime(160, now + 0.08);
    tapOsc.frequency.exponentialRampToValueAtTime(65, now + 0.19);
    tapGain.gain.setValueAtTime(0.18, now + 0.08);
    tapGain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    tapOsc.connect(tapGain);
    tapGain.connect(ctx.destination);
    tapOsc.start(now + 0.08);
    tapOsc.stop(now + 0.25);

    const exhale = ctx.createBufferSource();
    exhale.buffer = this.noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1100, now + 0.22);
    bp.frequency.exponentialRampToValueAtTime(650, now + 0.85);
    bp.Q.value = 1.6;

    const exhaleGain = ctx.createGain();
    exhaleGain.gain.setValueAtTime(0.001, now + 0.22);
    exhaleGain.gain.linearRampToValueAtTime(0.08, now + 0.34);
    exhaleGain.gain.exponentialRampToValueAtTime(0.001, now + 0.88);

    exhale.connect(bp);
    bp.connect(exhaleGain);
    exhaleGain.connect(ctx.destination);
    exhale.start(now + 0.22);
    exhale.stop(now + 0.92);
  }

  public updateDrinking(flowRate: number): void {
    if (this.muted || flowRate <= 0.02) {
      if (this.gulpGain && this.ctx && this.lastFlowRate > 0.02) {
        this.gulpGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
      }
      this.lastFlowRate = 0;
      return;
    }

    const ctx = this.ensureContext();
    if (!ctx || !this.noiseBuffer) return;

    if (!this.isGulpInitialized) {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.loop = true;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 300;
      filter.Q.value = 3.2;

      const lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = 4.2;

      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 140;

      const masterGain = ctx.createGain();
      masterGain.gain.value = 0;

      lfo.connect(lfoGain);
      lfoGain.connect(filter.frequency);

      src.connect(filter);
      filter.connect(masterGain);
      masterGain.connect(ctx.destination);

      src.start();
      lfo.start();

      this.gulpSource = src;
      this.gulpFilter = filter;
      this.gulpLfo = lfo;
      this.gulpLfoGain = lfoGain;
      this.gulpGain = masterGain;
      this.isGulpInitialized = true;
    }

    const now = ctx.currentTime;
    const clamped = Math.min(1, Math.max(0, flowRate));
    if (this.gulpLfo && this.gulpFilter && this.gulpGain && this.gulpLfoGain) {
      this.gulpLfo.frequency.setTargetAtTime(3.2 + clamped * 4.5, now, 0.08);
      this.gulpFilter.frequency.setTargetAtTime(260 + clamped * 240, now, 0.08);
      this.gulpLfoGain.gain.setTargetAtTime(110 + clamped * 160, now, 0.08);
      this.gulpGain.gain.setTargetAtTime(0.09 + clamped * 0.16, now, 0.06);
    }
    this.lastFlowRate = clamped;
  }

  public dispose(): void {
    try {
      this.gulpSource?.stop();
      this.gulpLfo?.stop();
      this.ctx?.close();
    } catch {
      // Ignore cleanup errors
    }
  }
}

export const beerAudio = new BeerAudioEngine();
