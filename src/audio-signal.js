const TAU = 2 * Math.PI;

export class EngineAudioSignal {
  constructor(sampleRate) {
    this.sampleRate = sampleRate;
    this.rpm = 0;
    this.firePhase = 0;
    this.motorPhase = 0;
    this.pulseAge = 1;
    this.firingPulse = 0;
    this.pulseMuffle = 0;
    this.exhaustLowPass = 0;
    this.starterLevel = 0;
    this.noise = 0;
    this.noiseNext = 0;
    this.noisePosition = 0;
    this.phaseCorrection = 0;
    this.transients = { backfire: 0, afterfire: 0, knock: 0, slap: 0 };
    this.transientAge = { backfire: 1, afterfire: 1, knock: 1, slap: 1 };
    this.afterfireHz = 160;
    this.pending = [];
    this.clock = 0;
    this.seed = 9353;
    this.set({ rpm: 0, combustion: 0, starter: 0, exhaust: 0.6, playback: 0 });
  }

  set(settings) {
    const rate = settings.playback ?? 1;
    if (this.target?.playback !== rate || settings.resetEvents) this.pending.length = 0;
    for (const event of settings.events ?? []) this.pending.push({ ...event, at: this.clock + event.delay });
    if (settings.events?.length) this.pending.sort((a, b) => a.at - b.at);
    for (const kind of Object.keys(this.transients)) {
      if (settings.effects?.[kind] > 0) {
        this.transients[kind] = Math.min(1, settings.effects[kind]);
        this.transientAge[kind] = 0;
      } else if (rate === 0) {
        this.transients[kind] = 0;
        this.transientAge[kind] = 1;
      }
    }
    if (Number.isFinite(settings.phase)) {
      if (!this.target?.playback || this.target.playback !== rate) {
        this.firePhase = settings.phase;
        this.pulseAge = 1;
        this.firingPulse = 0;
        this.phaseCorrection = 0;
      } else {
        const error = (settings.phase - this.firePhase + 1.5) % 1 - 0.5;
        const maxCorrection = 0.22 * settings.rpm * (settings.cylinders ?? 1) / 120;
        this.phaseCorrection = Math.max(-maxCorrection, Math.min(maxCorrection, error * 12));
      }
    }
    this.target = settings;
  }

  render(output) {
    const rate = this.target.playback ?? 1;
    if (rate === 0) { output.fill(0); return; }
    const dt = rate / this.sampleRate;
    const smoothing = -Math.expm1(-1 / (this.sampleRate * 0.018));
    const bore = this.target.bore ?? 72;
    const knockHz = Math.min(this.sampleRate * 0.40, (this.target.knockHz ?? 6600));
    const skirtHz = 680 * 72 / bore;
    for (let index = 0; index < output.length; index += 1) {
      while (this.pending.length && this.pending[0].at <= this.clock) {
        const { kind, strength, muffle, toneHz } = this.pending.shift();
        if (kind === 'blowdown') {
          this.pulseAge = 0;
          this.firingPulse = strength;
          this.pulseMuffle = muffle ?? 0;
        } else {
          if (kind === 'afterfire' && toneHz > 0) this.afterfireHz = toneHz;
          this.transients[kind] = strength;
          this.transientAge[kind] = 0;
        }
      }
      this.clock += dt;
      this.rpm += (this.target.rpm - this.rpm) * smoothing;
      this.starterLevel += (this.target.starter - this.starterLevel) * smoothing;
      this.firePhase += Math.max(0, this.rpm * (this.target.cylinders ?? 1) / 120 + this.phaseCorrection) * dt;
      if (this.firePhase >= 1) {
        this.firePhase -= 1;
        if (!this.target.events) {
          this.pulseAge = 0;
          this.firingPulse = this.target.combustion * (0.90 + 0.10 * Math.abs(this.noise));
          this.pulseMuffle = 0;
        }
      }

      this.noisePosition += rate;
      if (this.noisePosition >= 1) {
        this.noisePosition -= 1;
        this.seed = (1664525 * this.seed + 1013904223) >>> 0;
        this.noise = this.noiseNext;
        this.noiseNext = 0.78 * this.noise + 0.22 * (this.seed / 2147483648 - 1);
      }
      const noise = this.noise + (this.noiseNext - this.noise) * this.noisePosition;
      const age = this.pulseAge;
      const muffled = this.pulseMuffle;
      const resonance = (107 + 46 * this.target.exhaust) * (1 - 0.12 * muffled);
      const pressureWave = Math.exp(-36 * age) * (
        0.81 * Math.sin(TAU * (resonance * age - 80 * age * age)) +
        0.44 * (1 - 0.65 * muffled) * Math.sin(TAU * resonance * 1.71 * age) * Math.exp(-28 * age) +
        1.1 * (1 - 0.72 * muffled) * noise * Math.exp(-38 * age)
      );
      const attack = Math.min(1, age * (1600 - 1050 * muffled));
      const firing = this.firingPulse * attack * pressureWave;
      const cutoff = 3200 / (1 + 8 * muffled);
      this.exhaustLowPass += -Math.expm1(-TAU * cutoff * dt) * (firing - this.exhaustLowPass);
      const air = (0.13 * noise + 0.035 * Math.sin(TAU * this.firePhase * 4)) * Math.min(1, this.rpm / 4400);
      const whineHz = 121 + 0.54 * Math.min(this.rpm, this.target.starterSpeed ?? 850);
      this.motorPhase = (this.motorPhase + whineHz * dt) % 1;
      const shaft = this.starterLevel * (
        0.18 * Math.sin(TAU * this.motorPhase) + 0.075 * Math.sin(TAU * this.motorPhase * 3) + 0.10 * noise
      );
      let accents = 0;
      for (const kind of ['backfire', 'afterfire', 'knock', 'slap']) {
        const t = this.transientAge[kind];
        if (t >= 0.18) continue;
        const after = kind === 'afterfire';
        let wave;
        if (kind === 'slap') {
          wave = 0.46 * Math.exp(-620 * t) * (Math.sin(TAU * skirtHz * t) +
            0.45 * Math.sin(TAU * 2.15 * skirtHz * t) + 0.7 * noise);
        } else if (kind === 'knock') {
          wave = 0.58 * Math.exp(-410 * t) * (Math.sin(TAU * knockHz * t) +
            0.30 * Math.sin(TAU * Math.min(this.sampleRate * 0.45, knockHz * 1.65) * t) + 0.5 * noise);
        } else if (after) {
          const phase = this.afterfireHz * t;
          const crack = (Math.cos(TAU * 7 * phase) + 2.4 * noise) * Math.exp(-3.1 * phase);
          const pipe = 0.95 * Math.sin(TAU * phase) * Math.exp(-0.31 * phase) +
            0.55 * Math.sin(TAU * 3 * phase) * Math.exp(-0.75 * phase);
          wave = crack + pipe;
        } else {
          wave = (Math.sin(TAU * 232 * t) + 1.8 * noise) * Math.exp(-75 * t);
        }
        accents += this.transients[kind] * Math.min(1, t * 2400) * wave;
        this.transientAge[kind] = t + dt;
      }
      output[index] = Math.tanh(this.exhaustLowPass + air + shaft + accents);
      this.pulseAge = Math.min(1, age + dt);
    }
  }
}
