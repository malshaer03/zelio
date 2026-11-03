import { MAX_MESSAGE_CHARS } from "../../limits.js";
import type { VoiceStatus } from "../../voice/whisper.js";
import { Segmenter } from "./segmenter.js";

/**
 * The microphone half of dictation.
 *
 * The browser's own SpeechRecognition is not used on purpose: Chrome's streams
 * the audio to Google, Safari's on-device path cannot be forced from script,
 * and a board whose promise is "your machine, your keys" should not have a
 * feature that quietly breaks it. So recording is local, and the words come
 * back from the server's whisper.cpp — this file only has to produce files
 * whisper can read, while the person keeps talking.
 *
 * Capture is an `AudioWorklet`, not `MediaRecorder`, because streaming needs
 * the samples themselves: a phrase has to be cut and sent while the recording
 * is still running, and a WebM fragment cannot be cut at an arbitrary point.
 * Raw float blocks arrive ~12 times a second, the segmenter finds the pauses,
 * and each finished phrase becomes a 16 kHz mono WAV.
 */

/** What the board hands the microphone button: the server's three doors. */
export interface Dictation {
  status(): Promise<VoiceStatus>;
  prepare(): Promise<VoiceStatus>;
  transcribe(wav: ArrayBuffer): Promise<string>;
}

/** Whisper's input rate. Anything else is resampled before it is sent. */
export const SAMPLE_RATE = 16_000;

/** Two minutes is a long description; the server refuses more than four. */
export const MAX_RECORDING_MS = 120_000;

/**
 * Voice is a sentence, then two more. It joins what is already in the field
 * instead of replacing it, because a person who typed half a thought and then
 * started talking meant both halves. The cap is the composer's own, so the
 * field cannot end up holding more than the server accepts.
 */
export function appendTranscript(
  existing: string,
  said: string,
  limit: number = MAX_MESSAGE_CHARS,
): string {
  const words = said.replace(/\s+/g, " ").trim();
  if (!words) return existing;
  const base = existing.replace(/\s+$/, "");
  const joined = base ? `${base} ${words}` : words;
  return joined.length > limit ? joined.slice(0, limit) : joined;
}

/**
 * Float samples to a WAV file the CLI can open, 16-bit PCM mono. Clamping
 * matters: the off-line context can return slightly over 1.0, and wrapping that
 * to -32768 is a click the decoder hears as a word.
 */
export function encodeWav(samples: Float32Array, sampleRate: number = SAMPLE_RATE): ArrayBuffer {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const text = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index += 1) {
      view.setUint8(offset + index, value.charCodeAt(index));
    }
  };

  text(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // format: PCM
  view.setUint16(22, 1, true); // channels: mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  text(36, "data");
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let index = 0; index < samples.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, samples[index] ?? 0));
    view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
    offset += 2;
  }

  return buffer;
}

export function canRecord(): boolean {
  return (
    typeof navigator !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof AudioWorkletNode !== "undefined" &&
    typeof AudioContext !== "undefined"
  );
}

/**
 * Runs inside the audio thread. It batches 4096 frames before posting, so the
 * main thread sees ~12 messages a second instead of one every 2.7 ms, and the
 * recording stays cheap enough to sit beside a React render loop.
 */
const CAPTURE_WORKLET = `
class ZelioCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(4096);
    this.filled = 0;
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel || channel.length === 0) return true;
    for (let index = 0; index < channel.length; index += 1) {
      this.block[this.filled] = channel[index];
      this.filled += 1;
      if (this.filled === this.block.length) {
        this.port.postMessage(this.block.slice(0));
        this.filled = 0;
      }
    }
    return true;
  }
}
registerProcessor("zelio-capture", ZelioCapture);
`;

/**
 * The microphone's rate to whisper's.
 *
 * Deliberately not an `OfflineAudioContext`: rendering one at a rate that is
 * not the device's rate never resolves on some machines, which is a silent
 * hang in the middle of dictation. Each output sample averages the input window
 * it covers, so the 48 kHz → 16 kHz case is a three-tap box filter — enough
 * anti-aliasing for speech, and it runs in microseconds instead of a second
 * audio graph.
 */
export function resample(
  samples: Float32Array,
  from: number,
  to: number = SAMPLE_RATE,
): Float32Array {
  if (from === to) return samples.slice();
  const ratio = from / to;
  const length = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(length);
  for (let index = 0; index < length; index += 1) {
    const start = index * ratio;
    const end = start + ratio;
    let sum = 0;
    let count = 0;
    for (let at = Math.floor(start); at < Math.ceil(end); at += 1) {
      sum += samples[at] ?? 0;
      count += 1;
    }
    out[index] = count > 0 ? sum / count : 0;
  }
  return out;
}

export interface CaptureHandlers {
  /** One finished phrase, ready to POST. Called while recording continues. */
  onSegment: (wav: ArrayBuffer) => void;
  /** The microphone failed, or a phrase could not be converted. */
  onError: (cause: unknown) => void;
}

/** A microphone that is open and streaming phrases. */
export interface Capture {
  /** Close the microphone and hand over the last phrase. Resolves when done. */
  stop(): Promise<void>;
  /** Close the microphone and drop whatever was being said. */
  cancel(): void;
  /**
   * The phrase being spoken right now, as a WAV, without ending it. Called on a
   * timer while the person talks, so the field can show a growing sentence.
   */
  preview(): ArrayBuffer | null;
}

export async function startCapture(handlers: CaptureHandlers): Promise<Capture> {
  if (!canRecord()) throw new Error("this browser cannot open a microphone");

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  });

  const context = new AudioContext();
  // Safari hands back a suspended context, and a suspended context delivers no
  // blocks: the microphone would look open and never say anything.
  await context.resume();
  const module = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: "text/javascript" }));
  try {
    await context.audioWorklet.addModule(module);
  } catch (cause) {
    // A context that never got its worklet has no owner: release the mic and
    // the audio unit now, or the browser keeps showing a recording in progress.
    for (const track of stream.getTracks()) track.stop();
    await context.close().catch(() => undefined);
    throw cause;
  } finally {
    URL.revokeObjectURL(module);
  }

  const rate = context.sampleRate;
  const segmenter = new Segmenter({ sampleRate: rate });
  const source = context.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(context, "zelio-capture");
  // A zero gain is not a mute button: it is what keeps the graph connected
  // without playing the microphone back into the speakers.
  const mute = context.createGain();
  mute.gain.value = 0;
  source.connect(node);
  node.connect(mute);
  mute.connect(context.destination);

  // Synchronous on purpose: a phrase becomes a file in microseconds, and an
  // ordered queue would be one more thing that can stall mid-dictation.
  const emit = (samples: Float32Array) => {
    if (samples.length === 0) return;
    try {
      handlers.onSegment(encodeWav(resample(samples, rate), SAMPLE_RATE));
    } catch (cause) {
      handlers.onError(cause);
    }
  };

  const onAudio = (event: MessageEvent<Float32Array>) => {
    for (const phrase of segmenter.push(event.data)) emit(phrase);
  };
  node.port.addEventListener("message", onAudio);
  // An `onmessage` assignment starts a MessagePort; `addEventListener` does
  // not, and a port that was never started queues every block forever.
  node.port.start();

  const close = async () => {
    node.port.removeEventListener("message", onAudio);
    source.disconnect();
    node.disconnect();
    mute.disconnect();
    for (const track of stream.getTracks()) track.stop();
    await context.close().catch(() => undefined);
  };

  return {
    async stop(): Promise<void> {
      const last = segmenter.flush();
      if (last) emit(last);
      await close();
    },

    cancel(): void {
      void close();
    },

    preview(): ArrayBuffer | null {
      const samples = segmenter.snapshot();
      // Under ~1 s whisper tends to answer with a fragment of noise; a preview
      // that guesses is worse than no preview.
      if (!samples || samples.length < rate * 0.9) return null;
      try {
        return encodeWav(resample(samples, rate), SAMPLE_RATE);
      } catch {
        return null;
      }
    },
  };
}
