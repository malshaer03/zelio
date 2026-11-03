import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ZelioDb } from "../src/db/db.js";
import { createApp } from "../src/server/app.js";
import { generateToken } from "../src/server/auth.js";
import {
  MAX_AUDIO_BYTES,
  VoiceError,
  askWhisperServer,
  createVoice,
  parseTranscript,
  transcribe,
  voiceStatus,
  type Voice,
} from "../src/voice/whisper.js";
import { Segmenter } from "../src/web/lib/segmenter.js";
import { decodeWav } from "../src/voice/wav.js";
import { createVoice as createDictation } from "../src/voice/index.js";
import { appendTranscript, encodeWav, resample } from "../src/web/lib/voice.js";

const PORT = 7440;
const HOST = `127.0.0.1:${PORT}`;

const made: string[] = [];
const env: NodeJS.ProcessEnv = { ...process.env };

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

/** A binary whose only job is to write the text file whisper would have written. */
function fakeWhisper(body: string): string {
  const dir = tempDir("zelio-voice-bin-");
  const path = join(dir, "whisper-cli");
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

const WRITE_TEXT = `
out=""
while [ $# -gt 0 ]; do
  if [ "$1" = "-of" ]; then out="$2"; fi
  shift
done
printf '  make the weekly digest land on monday  \\n' > "$out.txt"
`;

/** A build that aborts on Metal before decoding anything, the way Homebrew's does. */
const WRITE_TEXT_ON_CPU_ONLY = `
out=""
cpu=0
while [ $# -gt 0 ]; do
  [ "$1" = "-ng" ] && cpu=1
  if [ "$1" = "-of" ]; then out="$2"; fi
  shift
done
[ "$cpu" -eq 0 ] && exit 134
printf 'the cpu heard this' > "$out.txt"
`;

/** A model is anything over a megabyte that whisper could open. */
function fakeModel(): string {
  const path = join(tempDir("zelio-voice-model-"), "ggml-base.en.bin");
  writeFileSync(path, Buffer.alloc(1_100_000));
  return path;
}

beforeEach(() => {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("ZELIO_") && !key.startsWith("ZELIO_WHISPER_TEST_")) {
      delete process.env[key];
    }
  }
});

afterEach(() => {
  process.env = { ...env };
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("a sentence becomes a file whisper can read", () => {
  it("writes a 16-bit mono PCM WAV at the rate whisper expects", () => {
    const wav = encodeWav(new Float32Array([0, 0.5, -0.5, 1]), 16_000);
    const view = new DataView(wav);
    const text = (offset: number, length: number) =>
      String.fromCharCode(...new Uint8Array(wav, offset, length));

    expect(text(0, 4)).toBe("RIFF");
    expect(text(8, 4)).toBe("WAVE");
    expect(text(12, 4)).toBe("fmt ");
    expect(text(36, 4)).toBe("data");
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint16(34, true)).toBe(16);
    // 44 bytes of header plus two bytes per sample, and nothing else.
    expect(wav.byteLength).toBe(44 + 4 * 2);
    expect(view.getUint32(40, true)).toBe(4 * 2);
    expect(view.getInt16(44, true)).toBe(0);
    expect(view.getInt16(46, true)).toBe(Math.trunc(0.5 * 0x7fff));
  });

  it("clamps instead of wrapping, because a wrap is a click the decoder hears", () => {
    const wav = encodeWav(new Float32Array([2, -2]));
    const view = new DataView(wav);
    expect(view.getInt16(44, true)).toBe(0x7fff);
    expect(view.getInt16(46, true)).toBe(-0x8000);
  });
});

const RATE = 48_000;
const BLOCK = 4_800; // 100 ms of microphone audio, the size the worklet posts.

/** A loud block (220 Hz, well above the threshold) or a silent one. */
const speechBlock = (amplitude = 0.3): Float32Array => {
  const samples = new Float32Array(BLOCK);
  for (let index = 0; index < BLOCK; index += 1) {
    samples[index] = amplitude * Math.sin((2 * Math.PI * 220 * index) / RATE);
  }
  return samples;
};
const quietBlock = (): Float32Array => new Float32Array(BLOCK);

const segmenter = (over: Partial<ConstructorParameters<typeof Segmenter>[0]> = {}) =>
  new Segmenter({ sampleRate: RATE, threshold: 0.01, ...over });

const feed = (subject: Segmenter, blocks: Float32Array[]): Float32Array[] =>
  blocks.flatMap((block) => subject.push(block));

describe("finding the pause between phrases", () => {
  it("waits instead of cutting silence into phrases", () => {
    const subject = segmenter();
    expect(feed(subject, [quietBlock(), quietBlock(), quietBlock()])).toHaveLength(0);
    expect(subject.flush()).toBeNull();
  });

  it("cuts a phrase on the pause after it, keeping a little of the quiet", () => {
    const subject = segmenter();
    // 0.4 s of speech, then a 1 s pause: the phrase is the speech plus the
    // 300 ms of pre-roll, and nothing more — the rest of the pause is dropped.
    const finished = feed(subject, [
      speechBlock(),
      speechBlock(),
      speechBlock(),
      speechBlock(),
      ...Array.from({ length: 10 }, quietBlock),
    ]);

    expect(finished).toHaveLength(1);
    expect(finished[0]?.length).toBe(Math.round(0.4 * RATE) + Math.round(0.3 * RATE));
  });

  it("keeps a little audio from before the first word", () => {
    const subject = segmenter();
    feed(subject, [quietBlock(), quietBlock(), quietBlock()]);
    const finished = feed(subject, [speechBlock(), speechBlock(), ...Array(10).fill(quietBlock())]);

    expect(finished).toHaveLength(1);
    // Two blocks of speech plus the pre-roll that was waiting for them.
    expect(finished[0]?.length).toBeGreaterThan(BLOCK * 2);
  });

  it("hands back one phrase per pause, in order", () => {
    const subject = segmenter();
    const pause = Array.from({ length: 8 }, quietBlock);
    const finished = feed(subject, [
      speechBlock(),
      speechBlock(),
      ...pause,
      speechBlock(),
      speechBlock(),
      speechBlock(),
      ...pause,
    ]);

    expect(finished).toHaveLength(2);
    expect(finished[1]?.length).toBeGreaterThan(finished[0]?.length ?? 0);
  });

  it("cuts a monologue so words keep arriving without a pause", () => {
    const subject = segmenter({ maxSegmentMs: 2_000 });
    const finished = feed(
      subject,
      Array.from({ length: 30 }, () => speechBlock()),
    );

    expect(finished.length).toBeGreaterThan(0);
    expect(finished[0]?.length).toBe(Math.round(2 * RATE));
  });

  it("shows the phrase being spoken without ending it", () => {
    const subject = segmenter();
    expect(subject.snapshot()).toBeNull();

    feed(subject, [speechBlock(), speechBlock()]);
    expect(subject.snapshot()?.length).toBe(Math.round(0.2 * RATE));

    // The same phrase, just longer: a preview never consumes the audio.
    feed(subject, [speechBlock()]);
    expect(subject.snapshot()?.length).toBe(Math.round(0.3 * RATE));

    // The pause still ends it exactly once, and the preview cleans up after.
    expect(feed(subject, Array.from({ length: 8 }, quietBlock))).toHaveLength(1);
    expect(subject.snapshot()).toBeNull();
  });

  it("keeps what was said when stop interrupts a phrase", () => {
    const subject = segmenter();
    feed(subject, [speechBlock(), speechBlock()]);
    expect(subject.flush()?.length).toBe(Math.round(0.2 * RATE));
  });
});

describe("the microphone's rate becomes whisper's", () => {
  it("throws away two samples in three at 48 kHz", () => {
    const samples = new Float32Array(48_000).fill(0.5);
    expect(resample(samples, 48_000).length).toBe(16_000);
  });

  it("holds a steady signal steady, so silence stays silence", () => {
    expect(
      Array.from(resample(new Float32Array(4_800).fill(0.5), 48_000)).every((v) => v === 0.5),
    ).toBe(true);
    expect(Array.from(resample(new Float32Array(4_800), 48_000)).every((v) => v === 0)).toBe(true);
  });

  it("keeps the shape of speech rather than the aliasing of a plain drop", () => {
    const input = new Float32Array(48_000);
    for (let index = 0; index < input.length; index += 1) {
      input[index] = 0.4 * Math.sin((2 * Math.PI * 220 * index) / 48_000);
    }
    const out = resample(input, 48_000);
    const peak = out.reduce((highest, value) => Math.max(highest, Math.abs(value)), 0);
    // A 220 Hz tone is nowhere near the cut, so it survives at full height.
    expect(peak).toBeGreaterThan(0.38);
    expect(peak).toBeLessThan(0.41);
  });

  it("hands back a copy when no rate change is needed", () => {
    const samples = new Float32Array([0.25, -0.5]);
    const out = resample(samples, 16_000);
    expect(Array.from(out)).toEqual([0.25, -0.5]);
    expect(out).not.toBe(samples);
  });
});

describe("reading back the WAV the page sends", () => {
  it("round-trips the samples the browser encoded", () => {
    const samples = new Float32Array([0, 0.5, -0.5, 0.25]);
    const audio = decodeWav(new Uint8Array(encodeWav(samples, 16_000)));
    expect(audio.sampleRate).toBe(16_000);
    expect(Array.from(audio.samples).map((value) => Math.round(value * 1e4) / 1e4)).toEqual([
      0, 0.5, -0.5, 0.25,
    ]);
  });

  it("refuses audio it would have to guess about", () => {
    expect(() => decodeWav(new Uint8Array([1, 2, 3]))).toThrow();
    const stereo = new Uint8Array(encodeWav(new Float32Array(8), 16_000));
    // channels = 2, the one field a recognizer cannot infer for itself
    new DataView(stereo.buffer).setUint16(22, 2, true);
    expect(() => decodeWav(stereo)).toThrow(/mono/);
  });
});

describe("what whisper heard becomes a sentence", () => {
  it("drops non-speech tags instead of putting them in a ticket", () => {
    expect(parseTranscript("  [BLANK_AUDIO]  \n")).toBe("");
    expect(parseTranscript("make it weekly\n[MUSIC]\nnot daily")).toBe("make it weekly not daily");
    expect(parseTranscript("(wind blowing) ship the digest")).toBe("ship the digest");
  });

  it("keeps the words and the punctuation it was given", () => {
    expect(parseTranscript("  Add a weekly digest, please.  \n\n")).toBe(
      "Add a weekly digest, please.",
    );
  });
});

describe("joining dictation to what was already typed", () => {
  it("picks up where the person stopped, with one space", () => {
    expect(appendTranscript("weekly digests", "for every repo")).toBe(
      "weekly digests for every repo",
    );
    expect(appendTranscript("weekly digests  ", "  for every repo  ")).toBe(
      "weekly digests for every repo",
    );
  });

  it("types into an empty field and leaves the field alone for silence", () => {
    expect(appendTranscript("", "digests on monday")).toBe("digests on monday");
    expect(appendTranscript("digests", "   ")).toBe("digests");
    expect(appendTranscript("digests", "")).toBe("digests");
  });

  it("cannot push the field past what the route accepts", () => {
    const said = "x".repeat(60);
    expect(appendTranscript("y".repeat(20), said, 50)).toHaveLength(50);
  });
});

describe("finding a local whisper", () => {
  it("is ready when the binary and the model are both there", async () => {
    process.env.ZELIO_WHISPER_BIN = fakeWhisper(WRITE_TEXT);
    process.env.ZELIO_WHISPER_MODEL = fakeModel();

    const status = await voiceStatus();
    expect(status.ready).toBe(true);
    expect(status.canPrepare).toBe(false);
    expect(status.reason).toBeNull();
  });

  it("offers the model download when that is all that is missing", async () => {
    process.env.ZELIO_WHISPER_BIN = fakeWhisper(WRITE_TEXT);
    process.env.ZELIO_WHISPER_MODEL = join(tempDir("zelio-voice-empty-"), "ggml-base.en.bin");

    const status = await voiceStatus();
    expect(status.ready).toBe(false);
    expect(status.canPrepare).toBe(true);
    expect(status.model).toBeNull();
  });

  it("treats a truncated model as no model", async () => {
    const path = join(tempDir("zelio-voice-stub-"), "ggml-base.en.bin");
    writeFileSync(path, "lmgg");
    process.env.ZELIO_WHISPER_BIN = fakeWhisper(WRITE_TEXT);
    process.env.ZELIO_WHISPER_MODEL = path;

    expect((await voiceStatus()).canPrepare).toBe(true);
  });

  it("names the install when there is no binary at all", async () => {
    const dir = tempDir("zelio-voice-none-");
    process.env.PATH = dir;
    process.env.ZELIO_VOICE_DIR = join(dir, "voice");

    const status = await voiceStatus();
    expect(status.ready).toBe(false);
    expect(status.canPrepare).toBe(false);
    expect(status.reason).toContain("brew install whisper-cpp");
  });
});

/** A stand-in for `whisper-server`: answers `/inference` and records the body. */
async function stubServer(
  status: number,
  payload: unknown,
): Promise<{ port: number; seen: () => string; close: () => Promise<void> }> {
  let seen = "";
  const server = createHttpServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      seen = body;
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(payload));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    port,
    seen: () => seen,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

describe("the warm server", () => {
  it("returns the words it was given, tags removed", async () => {
    const stub = await stubServer(200, { text: " [BLANK_AUDIO] digests on monday  \n" });
    try {
      expect(await askWhisperServer(stub.port, new Uint8Array([1, 2, 3]))).toBe(
        "digests on monday",
      );
    } finally {
      await stub.close();
    }
  });

  it("sends the prompt, because the jargon is the whole point", async () => {
    const stub = await stubServer(200, { text: "hello" });
    try {
      await askWhisperServer(stub.port, new Uint8Array([1]), { prompt: "pull requests" });
      expect(stub.seen()).toContain("pull requests");
    } finally {
      await stub.close();
    }
  });

  it("treats an error answer as a failure, not as silence", async () => {
    const stub = await stubServer(500, { error: "no" });
    try {
      await expect(askWhisperServer(stub.port, new Uint8Array([1]))).rejects.toBeInstanceOf(
        VoiceError,
      );
    } finally {
      await stub.close();
    }
  });
});

describe("choosing an engine", () => {
  it("uses whisper when asked, even where Moonshine could be downloaded", async () => {
    process.env.ZELIO_VOICE_ENGINE = "whisper";
    process.env.ZELIO_WHISPER_BIN = fakeWhisper(WRITE_TEXT);
    process.env.ZELIO_WHISPER_MODEL = fakeModel();

    const status = await createDictation().status();
    expect(status.ready).toBe(true);
    expect(status.bin).not.toBeNull();
  });
});

describe("transcribing", () => {
  it("runs the binary and returns the sentence, trimmed", async () => {
    process.env.ZELIO_WHISPER_BIN = fakeWhisper(WRITE_TEXT);
    process.env.ZELIO_WHISPER_MODEL = fakeModel();

    expect(await transcribe(new Uint8Array([1, 2, 3]), { gpu: false })).toBe(
      "make the weekly digest land on monday",
    );
  });

  it("retries on the CPU when the GPU build aborts before decoding", async () => {
    process.env.ZELIO_WHISPER_BIN = fakeWhisper(WRITE_TEXT_ON_CPU_ONLY);
    process.env.ZELIO_WHISPER_MODEL = fakeModel();

    expect(await transcribe(new Uint8Array([1, 2, 3]), { gpu: true })).toBe("the cpu heard this");
  });

  it("falls back to the CLI when the warm server cannot start", async () => {
    process.env.ZELIO_WHISPER_SERVER_BIN = fakeWhisper("exit 7");
    process.env.ZELIO_WHISPER_BIN = fakeWhisper(WRITE_TEXT);
    process.env.ZELIO_WHISPER_MODEL = fakeModel();

    // The server is an optimisation: a build that will not start costs one
    // attempt, not the dictation.
    const voice = createVoice({ gpu: false });
    expect(await voice.transcribe(new Uint8Array([1, 2, 3]))).toBe(
      "make the weekly digest land on monday",
    );
  });

  it("is ready with only the server binary installed", async () => {
    process.env.ZELIO_WHISPER_SERVER_BIN = fakeWhisper(WRITE_TEXT);
    process.env.ZELIO_WHISPER_MODEL = fakeModel();
    process.env.PATH = tempDir("zelio-voice-empty-path-");

    const status = await voiceStatus();
    expect(status.ready).toBe(true);
    expect(status.bin).toBeNull();
    expect(status.server).not.toBeNull();
  });

  it("refuses when there is no model to read", async () => {
    process.env.ZELIO_WHISPER_BIN = fakeWhisper(WRITE_TEXT);
    process.env.ZELIO_WHISPER_MODEL = join(tempDir("zelio-voice-none-"), "ggml-base.en.bin");

    await expect(transcribe(new Uint8Array([1]), { gpu: false })).rejects.toBeInstanceOf(
      VoiceError,
    );
  });
});

const wav = (): ArrayBuffer => encodeWav(new Float32Array(16_000));

function setup(voice?: Voice) {
  const db = new ZelioDb(":memory:");
  const token = generateToken();
  const app = createApp({ db, token, port: PORT, voice });
  return { app, token };
}

async function post(
  app: ReturnType<typeof createApp>,
  path: string,
  token: string | null,
  body: BodyInit,
  type = "audio/wav",
): Promise<Response> {
  return Promise.resolve(
    app.request(`http://${HOST}${path}`, {
      method: "POST",
      headers: {
        host: HOST,
        "content-type": type,
        ...(token ? { "x-zelio-token": token } : {}),
      },
      body,
    }),
  );
}

const stub = (overrides: Partial<Voice> = {}): Voice => ({
  status: async () => ({
    ready: true,
    bin: "whisper-cli",
    server: "whisper-server",
    model: "ggml-base.en.bin",
    canPrepare: false,
    reason: null,
  }),
  prepare: async () => ({
    ready: true,
    bin: "whisper-cli",
    server: "whisper-server",
    model: "ggml-base.en.bin",
    canPrepare: false,
    reason: null,
  }),
  transcribe: async () => "",
  ...overrides,
});

describe("the transcribe route", () => {
  it("needs the board token like every other door", async () => {
    const { app } = setup(stub());
    expect((await post(app, "/api/voice/transcribe", null, wav())).status).toBe(401);
  });

  it("only takes audio, not a JSON body that happens to be there", async () => {
    const { app, token } = setup(stub());
    const response = await post(app, "/api/voice/transcribe", token, "{}", "application/json");
    expect(response.status).toBe(415);
  });

  it("refuses bytes that are not a WAV", async () => {
    const { app, token } = setup(stub());
    const response = await post(app, "/api/voice/transcribe", token, new Uint8Array([1, 2, 3]));
    expect(response.status).toBe(415);
  });

  it("refuses a recording longer than a description", async () => {
    const { app, token } = setup(stub());
    const huge = new Uint8Array(MAX_AUDIO_BYTES + 1);
    const response = await post(app, "/api/voice/transcribe", token, huge);
    expect(response.status).toBe(413);
  });

  it("hands whisper the audio and returns the sentence", async () => {
    const received: Uint8Array[] = [];
    const { app, token } = setup(
      stub({
        transcribe: async (body) => {
          received.push(body);
          return "digests on monday";
        },
      }),
    );

    const response = await post(app, "/api/voice/transcribe", token, wav());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ text: "digests on monday" });
    expect(received).toHaveLength(1);
    expect(received[0]?.byteLength).toBe(wav().byteLength);
  });

  it("reports a machine without whisper as unavailable, not as a bad request", async () => {
    const { app, token } = setup(
      stub({
        transcribe: async () => {
          throw new VoiceError("unavailable", "whisper.cpp is not installed");
        },
      }),
    );

    const response = await post(app, "/api/voice/transcribe", token, wav());
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ kind: "unavailable" });
  });
});
