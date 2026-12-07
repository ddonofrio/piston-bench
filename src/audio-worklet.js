import { EngineAudioSignal } from './audio-signal.js';

class EngineProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.engine = new EngineAudioSignal(sampleRate);
    this.port.onmessage = ({ data }) => this.engine.set(data);
  }

  process(_inputs, outputs) {
    this.engine.render(outputs[0][0]);
    return true;
  }
}

registerProcessor('piston-engine', EngineProcessor);
