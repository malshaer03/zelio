/**
 * Just enough RIFF to read what the browser records.
 *
 * The page sends 16 kHz mono 16-bit PCM (see `web/lib/voice.ts`), so the
 * decoder only has to walk the chunk list and hand back floats. It is
 * deliberately strict: a recognizer fed a different width or channel count
 * would not fail, it would just produce confident nonsense.
 */

export interface PcmAudio {
  samples: Float32Array;
  sampleRate: number;
}

const RIFF = 0x52494646;
const WAVE = 0x57415645;

export function decodeWav(bytes: Uint8Array): PcmAudio {
  if (bytes.byteLength < 44) throw new Error("that recording is too short to be a WAV");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, false) !== RIFF || view.getUint32(8, false) !== WAVE) {
    throw new Error("that is not a WAV file");
  }

  let format = 0;
  let channels = 0;
  let sampleRate = 0;
  let bits = 0;
  let data = -1;
  let length = 0;

  let at = 12;
  while (at + 8 <= bytes.byteLength) {
    const id = String.fromCharCode(
      bytes[at] ?? 0,
      bytes[at + 1] ?? 0,
      bytes[at + 2] ?? 0,
      bytes[at + 3] ?? 0,
    );
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (id === "fmt ") {
      format = view.getUint16(body, true);
      channels = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
      bits = view.getUint16(body + 14, true);
    } else if (id === "data") {
      data = body;
      length = Math.min(size, bytes.byteLength - body);
    }
    // Chunks are word-aligned: an odd size is followed by a pad byte.
    at = body + size + (size % 2);
  }

  if (format !== 1 || bits !== 16 || channels !== 1) {
    throw new Error("that audio is not 16-bit mono PCM");
  }
  if (data < 0 || length <= 0) throw new Error("that WAV has no audio in it");

  const count = Math.floor(length / 2);
  const samples = new Float32Array(count);
  for (let index = 0; index < count; index += 1) {
    samples[index] = view.getInt16(data + index * 2, true) / 0x8000;
  }
  return { samples, sampleRate };
}
