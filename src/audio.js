// ---------------------------------------------------------------------------
// AUDIO — every sound in the game is synthesized with WebAudio. No asset files.
// Gunshots are layered noise bursts + transient clicks + sub thumps; footsteps
// are filtered noise ticks; the ambience is a looping wind bed with randomly
// scheduled distant gunfire from the battlefield.
// ---------------------------------------------------------------------------

export const audio = {
  ctx: null, master: null, sfx: null, amb: null, noiseBuf: null,
  muted: false, stepAlt: false,
  _distantT: 5,

  init() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();

    this.master = this.ctx.createGain();
    this.master.gain.value = 0.9;
    const comp = this.ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.ratio.value = 5; comp.attack.value = 0.003; comp.release.value = 0.18;
    this.master.connect(comp);
    comp.connect(this.ctx.destination);

    this.sfx = this.ctx.createGain();
    this.sfx.gain.value = 1;
    this.sfx.connect(this.master);

    this.amb = this.ctx.createGain();
    this.amb.gain.value = 0.42;
    this.amb.connect(this.master);

    this.noiseBuf = this._noise(2.2);

    // Wind bed with slow gain LFO.
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf; src.loop = true;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 260; lp.Q.value = 0.6;
    const g = this.ctx.createGain(); g.gain.value = 0.5;
    const lfo = this.ctx.createOscillator(); lfo.frequency.value = 0.06;
    const lfoG = this.ctx.createGain(); lfoG.gain.value = 0.22;
    lfo.connect(lfoG); lfoG.connect(g.gain); lfo.start();
    src.connect(lp); lp.connect(g); g.connect(this.amb);
    src.start();
  },

  resume() { if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume(); },
  setMuted(m) {
    this.muted = m;
    if (this.master) this.master.gain.value = m ? 0 : 0.9;
  },

  _noise(dur) {
    const b = this.ctx.createBuffer(1, Math.max(1, this.ctx.sampleRate * dur), this.ctx.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return b;
  },

  noise(o) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime + (o.delay || 0);
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf; src.loop = true;
    const f = this.ctx.createBiquadFilter();
    f.type = o.type || 'bandpass';
    f.frequency.setValueAtTime(Math.max(30, o.freq || 1000), t);
    if (o.freq2) f.frequency.exponentialRampToValueAtTime(Math.max(30, o.freq2), t + (o.dur || 0.2));
    f.Q.value = o.q || 1;
    const g = this.ctx.createGain();
    const v = o.gain || 0.2;
    g.gain.setValueAtTime(v, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + (o.dur || 0.2));
    src.connect(f); f.connect(g);
    let out = g;
    if (this._pan !== undefined) {
      const p = this.ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, this._pan));
      g.connect(p); out = p;
    }
    out.connect(this.sfx);
    src.start(t, Math.random());
    src.stop(t + (o.dur || 0.2) + 0.05);
  },

  osc(o) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime + (o.delay || 0);
    const osc = this.ctx.createOscillator();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(o.f0 || 200, t);
    if (o.f1) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.f1), t + (o.dur || 0.2));
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(o.gain || 0.2, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + (o.dur || 0.2));
    osc.connect(g);
    let out = g;
    if (this._pan !== undefined) {
      const p = this.ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, this._pan));
      g.connect(p); out = p;
    }
    out.connect(this.sfx);
    osc.start(t); osc.stop(t + (o.dur || 0.2) + 0.05);
  },

  play(name, opts = {}) {
    if (!this.ctx) return;
    const prevPan = this._pan;
    this._pan = opts.pan;
    switch (name) {
      case 'shot': {
        const v = opts.dist ? 0.16 : (opts.gain || 0.55);
        if (opts.dist) {
          this.noise({ type: 'lowpass', freq: 1500, freq2: 320, dur: 0.5, gain: v, q: 0.7 });
          return;
        }
        // Body of the report.
        this.noise({ type: 'bandpass', freq: 2100, freq2: 320, dur: 0.22, gain: v, q: 0.55 });
        this.noise({ type: 'highpass', freq: 2600, dur: 0.08, gain: v * 0.6, q: 0.8 });
        // Mechanical crack.
        this.osc({ type: 'square', f0: 240, f1: 120, dur: 0.05, gain: v * 0.5 });
        this.osc({ type: 'square', f0: 90, f1: 50, dur: 0.09, gain: v * 0.8 });
        // Sub thump.
        this.osc({ type: 'sine', f0: 130, f1: 45, dur: 0.16, gain: v * 0.9 });
        break;
      }
      case 'shell':
        this.noise({ type: 'bandpass', freq: 3400 + Math.random() * 900, dur: 0.04, gain: 0.055, q: 7 });
        break;
      case 'step': {
        const alt = opts.alt ? 1.35 : 0.9;
        this.noise({ type: 'bandpass', freq: 420 * alt, dur: 0.07, gain: (opts.gain || 0.3) * (0.8 + Math.random() * 0.4), q: 1.1 });
        this.osc({ type: 'sine', f0: 70, f1: 45, dur: 0.06, gain: (opts.gain || 0.3) * 0.4 });
        break;
      }
      case 'land':
        this.osc({ type: 'sine', f0: 80, f1: 38, dur: 0.14, gain: opts.gain || 0.3 });
        this.noise({ type: 'lowpass', freq: 300, dur: 0.1, gain: (opts.gain || 0.3) * 0.7 });
        break;
      case 'impact':
        this.noise({ type: 'lowpass', freq: 900, dur: 0.06, gain: 0.14 });
        this.osc({ type: 'sine', f0: 120, f1: 60, dur: 0.05, gain: 0.12 });
        break;
      case 'metal':
        this.osc({ type: 'triangle', f0: 1500 + Math.random() * 400, f1: 700, dur: 0.09, gain: 0.12 });
        break;
      case 'empty':
        this.osc({ type: 'square', f0: 320, f1: 200, dur: 0.04, gain: 0.12 });
        break;
      case 'reloadOut':
        this.noise({ type: 'bandpass', freq: 900, dur: 0.05, gain: 0.18, q: 3 });
        this.osc({ type: 'square', f0: 700, f1: 400, dur: 0.05, gain: 0.12 });
        break;
      case 'reloadIn':
        this.noise({ type: 'bandpass', freq: 600, dur: 0.05, gain: 0.16, q: 3 });
        this.osc({ type: 'square', f0: 480, f1: 320, dur: 0.05, gain: 0.1 });
        break;
      case 'reloadBolt':
        this.noise({ type: 'bandpass', freq: 2200, dur: 0.04, gain: 0.16, q: 4 });
        this.noise({ type: 'bandpass', freq: 1400, dur: 0.03, gain: 0.1, delay: 0.07, q: 5 });
        break;
      case 'hitmarker':
        this.osc({ type: 'square', f0: 1350, f1: 1600, dur: 0.035, gain: 0.1 });
        break;
      case 'killmarker':
        this.osc({ type: 'square', f0: 1150, dur: 0.035, gain: 0.11 });
        this.osc({ type: 'square', f0: 1650, dur: 0.05, gain: 0.11, delay: 0.06 });
        break;
      case 'enemyHit':
        this.osc({ type: 'sine', f0: 190, f1: 90, dur: 0.09, gain: 0.2 });
        this.noise({ type: 'lowpass', freq: 500, dur: 0.06, gain: 0.16 });
        break;
      case 'enemyDie':
        this.osc({ type: 'sawtooth', f0: 230, f1: 68, dur: 0.34, gain: 0.16 });
        this.noise({ type: 'lowpass', freq: 420, dur: 0.3, gain: 0.14 });
        this.osc({ type: 'sine', f0: 110, f1: 45, dur: 0.25, gain: 0.2, delay: 0.05 });
        break;
      case 'playerHit':
        this.noise({ type: 'lowpass', freq: 700, dur: 0.1, gain: 0.25 });
        this.osc({ type: 'sine', f0: 150, f1: 70, dur: 0.12, gain: 0.2 });
        break;
      case 'explosion': {
        const v = opts.dist === undefined ? 1 : opts.dist;
        const g = 0.9 * v;
        this.noise({ type: 'lowpass', freq: 2400, freq2: 60, dur: 0.85, gain: g, q: 0.5 });
        this.osc({ type: 'sine', f0: 66, f1: 26, dur: 0.9, gain: g * 0.9 });
        this.osc({ type: 'sawtooth', f0: 120, f1: 40, dur: 0.35, gain: g * 0.4 });
        this.noise({ type: 'bandpass', freq: 700, dur: 0.5, gain: g * 0.3, q: 0.6, delay: 0.12 });
        this.noise({ type: 'highpass', freq: 2000, dur: 0.18, gain: g * 0.25, delay: 0.05 });
        break;
      }
      case 'waveHorn': {
        this.osc({ type: 'sawtooth', f0: 96, f1: 94, dur: 1.1, gain: 0.16 });
        this.osc({ type: 'sawtooth', f0: 146, f1: 144, dur: 1.1, gain: 0.12 });
        this.osc({ type: 'sine', f0: 48, dur: 1.1, gain: 0.16 });
        break;
      }
      case 'uiClick':
        this.osc({ type: 'square', f0: 900, f1: 700, dur: 0.04, gain: 0.08 });
        break;
      case 'spawn':
        this.noise({ type: 'bandpass', freq: 620, freq2: 220, dur: 0.5, gain: 0.12, q: 0.8 });
        break;
      default: break;
    }
    this._pan = prevPan;
  },

  // Ambient scheduling: distant battle chatter.
  update(dt) {
    if (!this.ctx) return;
    this._distantT -= dt;
    if (this._distantT <= 0) {
      this.play('shot', { dist: true });
      if (Math.random() < 0.3) this.play('explosion', { dist: 0.25 });
      this._distantT = 4 + Math.random() * 9;
    }
  },
};
