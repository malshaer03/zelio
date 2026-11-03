/**
 * Where one phrase ends and the next begins.
 *
 * Whisper is not a streaming decoder: it takes a file and returns a sentence.
 * So live dictation is built out of the other thing speech does — it pauses.
 * This finds those pauses in the microphone's audio and hands back the audio
 * between them, which lets the field fill in while the person is still talking
 * instead of after they press stop.
 *
 * The alternative, re-transcribing a sliding window every second and rewriting
 * the tail of the field, is what "live typing" looks like — and it looks like a
 * field that keeps correcting itself. A phrase is stable the moment it is cut.
 *
 * Energy, not a model: a voice-activity model here would be a second neural
 * dependency to catch the same pauses, and the threshold is adaptive anyway —
 * it learns the room from the quiet blocks before the first word.
 */

export interface SegmenterOptions {
  /** The rate the blocks arrive at, which is the microphone's own. */
  sampleRate: number;
  /** Silence that ends a phrase. Long enough not to cut a word, short enough to feel live. */
  silenceMs?: number;
  /** The longest a phrase may run before it is cut, so text keeps arriving while talking. */
  maxSegmentMs?: number;
  /** Audio kept before a phrase's first sound, so a hard consonant is not clipped. */
  preRollMs?: number;
  /** RMS that counts as speech. Derived from the room when absent. */
  threshold?: number;
}

const DEFAULTS = { silenceMs: 750, maxSegmentMs: 8_000, preRollMs: 300 };

function rootMeanSquare(samples: Float32Array): number {
  let sum = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const value = samples[index] ?? 0;
    sum += value * value;
  }
  return samples.length === 0 ? 0 : Math.sqrt(sum / samples.length);
}

function concat(chunks: Float32Array[], length: number): Float32Array {
  if (chunks.length === 1 && chunks[0]?.length === length) return chunks[0];
  const joined = new Float32Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.length;
  }
  return joined;
}

export class Segmenter {
  private readonly rate: number;
  private readonly silenceMs: number;
  private readonly maxMs: number;
  private readonly preRollMs: number;
  private readonly fixedThreshold: number | null;

  /** The room's own level, learned from the quiet blocks. */
  private noise = 0.002;
  private chunks: Float32Array[] = [];
  private total = 0;
  private speech = 0;
  private silence = 0;

  constructor(options: SegmenterOptions) {
    this.rate = options.sampleRate;
    this.silenceMs = options.silenceMs ?? DEFAULTS.silenceMs;
    this.maxMs = options.maxSegmentMs ?? DEFAULTS.maxSegmentMs;
    this.preRollMs = options.preRollMs ?? DEFAULTS.preRollMs;
    this.fixedThreshold = options.threshold ?? null;
  }

  /** Something has been said in the phrase being collected. */
  get speaking(): boolean {
    return this.speech > 0;
  }

  /** One block of microphone audio in; zero or more finished phrases out. */
  push(block: Float32Array): Float32Array[] {
    if (block.length === 0) return [];
    this.chunks.push(block);
    this.total += block.length;

    const rms = rootMeanSquare(block);
    const threshold = this.fixedThreshold ?? this.adaptive();
    if (rms >= threshold) {
      this.speech += block.length;
      this.silence = 0;
    } else {
      this.silence += block.length;
      // Only quiet blocks teach the room its level; speech would raise it.
      this.noise = this.noise * 0.9 + rms * 0.1;
    }

    const finished: Float32Array[] = [];
    const silenceLimit = (this.silenceMs / 1000) * this.rate;
    const maxSamples = (this.maxMs / 1000) * this.rate;

    if (this.speech > 0 && this.silence >= silenceLimit) {
      const phrase = this.take(true);
      if (phrase) finished.push(phrase);
    } else if (this.speech > 0 && this.total >= maxSamples) {
      // Somebody who does not pause still needs to see words arrive.
      const phrase = this.take(false);
      if (phrase) finished.push(phrase);
    } else if (this.speech === 0 && this.total > this.preRollSamples * 2) {
      // Waiting is not a phrase. Keep only enough to avoid clipping the first
      // consonant whenever it finally comes.
      this.trim();
    }

    return finished;
  }

  /**
   * What has been said since the last phrase ended, without consuming it.
   *
   * This is what makes the field grow mid-sentence: the same audio a second
   * later is a longer sentence, so it can be decoded again and shown as a
   * preview. Nothing is removed here — only `push` and `flush` end a phrase.
   */
  snapshot(): Float32Array | null {
    if (this.speech === 0 || this.total === 0) return null;
    const all = concat(this.chunks, this.total);
    const keep = this.total - this.silence + Math.min(this.silence, this.preRollSamples);
    return keep > 0 ? all.slice(0, keep) : null;
  }

  /** Stop pressed: hand back whatever was said, if anything. */
  flush(): Float32Array | null {
    if (this.speech === 0) {
      this.clear();
      return null;
    }
    return this.take(true);
  }

  private get preRollSamples(): number {
    return Math.round((this.preRollMs / 1000) * this.rate);
  }

  private adaptive(): number {
    return Math.min(0.06, Math.max(0.006, this.noise * 4));
  }

  /**
   * `trimSilence` keeps a little of the trailing quiet — whisper uses it as
   * context — and drops the rest, so a two-second pause does not become two
   * seconds of audio sent to be decoded.
   */
  private take(trimSilence: boolean): Float32Array | null {
    if (this.total === 0) return null;
    const all = concat(this.chunks, this.total);
    const keep = trimSilence
      ? this.total - this.silence + Math.min(this.silence, this.preRollSamples)
      : this.total;
    this.clear();
    return keep > 0 ? all.slice(0, keep) : null;
  }

  private trim(): void {
    const keep = Math.min(this.preRollSamples, this.total);
    if (keep === this.total) return;
    const all = concat(this.chunks, this.total);
    const tail = all.slice(this.total - keep);
    this.chunks = [tail];
    this.total = tail.length;
    this.speech = 0;
    this.silence = tail.length;
  }

  private clear(): void {
    this.chunks = [];
    this.total = 0;
    this.speech = 0;
    this.silence = 0;
  }
}
