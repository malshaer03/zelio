/**
 * The slice of `sherpa-onnx-node` this app uses. The package ships no types,
 * and the parts it does not expose to us are not worth describing.
 */
declare module "sherpa-onnx-node" {
  export interface Waveform {
    samples: Float32Array;
    sampleRate: number;
  }

  export interface OfflineStream {
    acceptWaveform(wave: Waveform): void;
  }

  export interface OfflineResult {
    text: string;
  }

  export class OfflineRecognizer {
    constructor(config: Record<string, unknown>);
    createStream(): OfflineStream;
    decode(stream: OfflineStream): void;
    getResult(stream: OfflineStream): OfflineResult;
  }
}
