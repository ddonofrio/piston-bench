import workletUrl from './audio-worklet.js?worker&url';
import { EngineAudioSignal } from './audio-signal.js';
import { soundEvents } from './bench.js';

export class EngineSound {
  constructor() {
    this.enabled = false;
    this.volume = 0.64;
    this.lastPacket = -Infinity;
  }

  async installProcessor() {
    try {
      await this.context.audioWorklet.addModule(workletUrl);
      this.processor = new AudioWorkletNode(this.context, 'piston-engine', { numberOfInputs: 0, outputChannelCount: [1] });
    } catch {
      // Older WebViews can have Web Audio without AudioWorklet support.
      this.fallback = new EngineAudioSignal(this.context.sampleRate);
      this.processor = this.context.createScriptProcessor(1024, 0, 1);
      this.processor.onaudioprocess = (event) => this.fallback.render(event.outputBuffer.getChannelData(0));
    }
    this.processor.connect(this.master);
  }

  async enable() {
    if (!this.context) {
      const Context = window.AudioContext || window.webkitAudioContext;
      if (!Context) throw new Error('Web Audio is unavailable');
      this.context = new Context({ latencyHint: 'interactive' });
      this.master = this.context.createGain();
      this.master.gain.value = 0;
      this.master.connect(this.context.destination);
      this.ready = this.installProcessor();
    }
    // Call resume in the crank or speaker click's activation, before awaiting the worklet.
    const resumed = this.context.resume();
    const ready = await new Promise((resolve) => {
      const timer = window.setTimeout(() => resolve(false), 2000);
      Promise.all([resumed, this.ready]).then(() => {
        window.clearTimeout(timer);
        resolve(this.context.state === 'running');
      }, () => {
        window.clearTimeout(timer);
        resolve(false);
      });
    });
    this.enabled = ready;
    this.updateVolume(this.volume);
    return ready;
  }

  mute() {
    this.enabled = false;
    this.updateVolume(this.volume);
  }

  updateVolume(volume) {
    this.volume = volume;
    if (this.master) this.master.gain.setTargetAtTime(this.enabled ? volume : 0, this.context.currentTime, 0.018);
  }

  send(settings) {
    if (this.fallback) this.fallback.set(settings);
    else this.processor?.port.postMessage(settings);
  }

  silence() {
    this.send({ rpm: 0, combustion: 0, starter: 0, exhaust: 0.6, playback: 0 });
    this.lastPlayback = 0;
  }

  update(bench, playback, viewAngle, cycle) {
    if (!this.enabled || this.context.state !== 'running') return;
    const now = this.context.currentTime;
    if (now - this.lastPacket < 0.018 && this.lastPlayback === playback) return;
    this.lastPacket = now;
    const continuous = this.lastPlayback === playback && bench.time >= this.lastSimTime && bench.time - this.lastSimTime < 0.12;
    const events = [];
    if (continuous && playback === 1) {
      for (const { kind, strength, muffle, time, toneHz } of bench.soundHistory) {
        if (time > this.lastSimTime) events.push({ kind, strength, muffle, toneHz, delay: time - this.lastSimTime });
      }
    } else if (continuous && playback > 0 && playback < 1) {
      const reached = (viewAngle - this.lastAngle + 720) % 720;
      for (let bin = Math.floor(this.lastAngle / 4) + 1; bin * 4 <= this.lastAngle + reached; bin++) {
        const delay = (bin * 4 - this.lastAngle) / Math.max(1, reached) * (bench.time - this.lastSimTime) * playback;
        for (let k = 0; k < bench.cylinders; k++) {
          const shifted = bin - Math.round(k * 180 / bench.cylinders);
          const sample = shifted <= 180 && shifted >= 0 ? (this.lastCycle ?? cycle).samples[shifted]
            : shifted > 180 ? cycle.samples[shifted - 180] : (this.lastCycle ?? cycle).samples[shifted + 180];
          for (const kind of soundEvents) {
            const strength = sample[kind + 'Pulse'];
            if (strength > 0.006) events.push({ kind, strength, delay, muffle: sample.blowdownMuffle, toneHz: sample.afterfireHz });
          }
        }
      }
    }
    this.lastSimTime = bench.time;
    this.lastAngle = viewAngle;
    this.lastCycle = cycle;
    this.lastPlayback = playback;
    const exhaustOpensAt = 540 - bench.settings.exhaustOpen;
    // Every cylinder blows down once per cycle, evenly spaced.
    const cylinders = bench.cylinders;
    const interval = 720 / cylinders;
    this.send({
      rpm: bench.rpm,
      cylinders,
      phase: ((viewAngle - exhaustOpensAt + 720) % interval) / interval,
      playback, events, resetEvents: !continuous, starterSpeed: bench.settings.starterSpeed, bore: bench.settings.bore,
      knockHz: 1.841 * Math.sqrt(1.34 * 287 * cycle.peakTemp * 0.78) / (Math.PI * cycle.geometry.bore),
      starter: bench.cranking ? Math.min(1, bench.settings.starterTorque / 32) : 0,
      exhaust: Math.min(1, bench.settings.exhaustLift / 9) * (1 - 0.006 * bench.settings.backPressure),
    });
  }
}
