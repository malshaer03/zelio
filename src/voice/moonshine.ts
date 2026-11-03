import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, open, readdir, rename, rm } from "node:fs/promises";
import { cpus, homedir } from "node:os";
import { dirname, join } from "node:path";

import { VoiceError, type Voice, type VoiceStatus } from "./whisper.js";
import { decodeWav } from "./wav.js";

/**
 * Moonshine, for people who want the words to keep up.
 *
 * Moonshine is a small encoder–decoder built for short utterances: it does not
 * pad everything to Whisper's 30-second window, so a three-second phrase costs
 * a three-second decode. That is the difference between text that trails you
 * and text that waits for you.
 *
 * The cost is accuracy: no prompt to bias toward repo vocabulary, no
 * punctuation, English only. That is the trade this file makes, and it is why
 * Whisper stays as the fallback rather than being deleted.
 *
 * Inference runs in-process through `sherpa-onnx-node`, which ships prebuilt
 * binaries per platform. The weights come from the sherpa model zoo on first
 * use and are unpacked next to the Whisper model, so a machine that has both
 * downloads neither twice.
 */

const MODELS = {
  tiny: "sherpa-onnx-moonshine-tiny-en-int8",
  base: "sherpa-onnx-moonshine-base-en-int8",
} as const;

type ModelName = keyof typeof MODELS;

function voiceDir(): string {
  return process.env.ZELIO_VOICE_DIR?.trim() || join(homedir(), ".zelio", "voice");
}

function modelName(): ModelName {
  return process.env.ZELIO_MOONSHINE_MODEL?.trim() === "base" ? "base" : "tiny";
}

export function moonshineModelDir(): string {
  return join(voiceDir(), MODELS[modelName()]);
}

const require = createRequire(import.meta.url);

/** The addon, or null when this platform has no prebuilt binary. */
function loadAddon(): typeof import("sherpa-onnx-node") | null {
  try {
    return require("sherpa-onnx-node") as typeof import("sherpa-onnx-node");
  } catch {
    return null;
  }
}

/**
 * The four graphs, found by shape rather than by exact name: the zoo renames
 * files between releases (`preprocess.onnx`, `preprocess.int8.onnx`), and a
 * prefix survives that where a fixed path does not.
 */
export interface MoonshineFiles {
  preprocessor: string;
  encoder: string;
  uncachedDecoder: string;
  cachedDecoder: string;
  tokens: string;
}

async function files(root: string): Promise<MoonshineFiles | null> {
  let names: string[];
  try {
    names = await readdir(root);
  } catch {
    return null;
  }

  const pick = (pattern: string | RegExp): string | null => {
    const matches =
      typeof pattern === "string"
        ? names.filter((name) => name === pattern)
        : names.filter((name) => pattern.test(name));
    // Prefer the quantized graph when the archive ships both.
    const chosen = matches.find((name) => name.includes("int8")) ?? matches[0];
    return chosen ? join(root, chosen) : null;
  };

  const preprocessor = pick(/^preprocess.*\.onnx$/);
  const encoder = pick(/^encode.*\.onnx$/);
  const uncachedDecoder = pick(/^uncached.*\.onnx$/);
  const cachedDecoder = pick(/^cached.*\.onnx$/);
  const tokens = pick("tokens.txt");
  if (!preprocessor || !encoder || !uncachedDecoder || !cachedDecoder || !tokens) return null;

  return { preprocessor, encoder, uncachedDecoder, cachedDecoder, tokens };
}

/** Bytes of the archive fetched so far, while an install is running. */
let fetched: { received: number; total: number } | null = null;

export function moonshineProgress(): { received: number; total: number } | null {
  return fetched;
}

export async function moonshineStatus(): Promise<{
  ready: boolean;
  canPrepare: boolean;
  model: string | null;
  reason: string | null;
  progress: { received: number; total: number } | null;
}> {
  if (!loadAddon()) {
    return {
      ready: false,
      canPrepare: false,
      model: null,
      reason: "the streaming recognizer is not available on this platform",
      progress: null,
    };
  }

  const dir = moonshineModelDir();
  if (await files(dir)) {
    return { ready: true, canPrepare: false, model: dir, reason: null, progress: null };
  }
  return { ready: false, canPrepare: true, model: null, reason: null, progress: fetched };
}

/** Two presses on the same button are one download, not two. */
let installing: Promise<void> | null = null;

function extract(archive: string, into: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("tar", ["-xjf", archive, "-C", into], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 2000) stderr += chunk.toString();
    });
    child.on("error", (cause) => {
      reject(new VoiceError("failed", `could not unpack the model: ${cause.message}`));
    });
    child.on("close", (code) => {
      if (code === 0) resolve();
      else
        reject(
          new VoiceError("failed", `could not unpack the model: ${stderr.trim().slice(-200)}`),
        );
    });
  });
}

async function downloadModel(target: string): Promise<void> {
  const name = MODELS[modelName()];
  const url = `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${name}.tar.bz2`;

  await mkdir(dirname(target), { recursive: true });
  const staging = await mkdtemp(join(voiceDir(), ".moonshine-"));
  try {
    const response = await fetch(url);
    if (!response.ok || !response.body) {
      throw new VoiceError("unavailable", `could not download ${name} (${response.status})`);
    }

    const total = Number(response.headers.get("content-length")) || 0;
    fetched = { received: 0, total };

    const archive = join(staging, `${name}.tar.bz2`);
    const file = await open(archive, "w");
    try {
      for await (const chunk of response.body) {
        await file.write(chunk);
        fetched = { received: (fetched?.received ?? 0) + chunk.byteLength, total };
      }
    } finally {
      await file.close();
      fetched = null;
    }

    // `tar` reads bzip2 and is on every machine that also has git; a JS
    // decompressor would be a dependency for one file format.
    await extract(archive, staging);
    const unpacked = (await readdir(staging)).find((entry) => entry.startsWith(name));
    if (!unpacked) throw new VoiceError("failed", "the model archive had no model in it");

    await rm(target, { recursive: true, force: true });
    await rename(join(staging, unpacked), target);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export async function prepareMoonshine(): Promise<void> {
  if (await files(moonshineModelDir())) return;
  if (!loadAddon()) {
    throw new VoiceError(
      "unavailable",
      "the streaming recognizer is not available on this platform",
    );
  }
  installing ??= downloadModel(moonshineModelDir()).finally(() => {
    installing = null;
  });
  await installing;
}

type Recognizer = import("sherpa-onnx-node").OfflineRecognizer;

let recognizer: { dir: string; instance: Recognizer } | null = null;

function recognizerFor(dir: string, found: MoonshineFiles): Recognizer {
  if (recognizer?.dir === dir) return recognizer.instance;
  const sherpa = loadAddon();
  if (!sherpa) {
    throw new VoiceError(
      "unavailable",
      "the streaming recognizer is not available on this platform",
    );
  }

  const instance = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      moonshine: {
        preprocessor: found.preprocessor,
        encoder: found.encoder,
        uncachedDecoder: found.uncachedDecoder,
        cachedDecoder: found.cachedDecoder,
      },
      tokens: found.tokens,
      // Half the cores: the decode is fast enough that a whole laptop's worth
      // of threads would only fight the board's own work.
      numThreads: Math.max(2, Math.min(4, Math.floor(cpus().length / 2))),
      provider: "cpu",
      debug: 0,
    },
  });

  recognizer = { dir, instance };
  return instance;
}

const sentenceCase = (text: string): string => {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  // Moonshine's vocabulary is lower-case; a field that starts mid-sentence
  // because of that is a fix the person should not have to make by hand.
  return cleaned === cleaned.toLowerCase()
    ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1)
    : cleaned;
};

export async function transcribeMoonshine(wav: Uint8Array): Promise<string> {
  const dir = moonshineModelDir();
  const found = await files(dir);
  if (!found) throw new VoiceError("unavailable", "the streaming model is not downloaded yet");

  const audio = decodeWav(wav);
  if (audio.sampleRate !== 16000) {
    throw new VoiceError("failed", "the streaming model needs 16 kHz audio");
  }
  if (audio.samples.length === 0) return "";

  const instance = recognizerFor(dir, found);
  const stream = instance.createStream();
  try {
    stream.acceptWaveform({ samples: audio.samples, sampleRate: audio.sampleRate });
    instance.decode(stream);
    return sentenceCase(instance.getResult(stream).text);
  } catch (cause) {
    throw new VoiceError("failed", cause instanceof Error ? cause.message : String(cause));
  }
}

function statusOf(status: Awaited<ReturnType<typeof moonshineStatus>>): VoiceStatus {
  return {
    ready: status.ready,
    bin: null,
    server: null,
    model: status.model,
    canPrepare: status.canPrepare,
    reason: status.reason,
    engine: "moonshine",
    progress: status.progress,
  };
}

export function createMoonshine(): Voice {
  return {
    status: async () => statusOf(await moonshineStatus()),
    prepare: async () => {
      await prepareMoonshine();
      return statusOf(await moonshineStatus());
    },
    transcribe: (wav: Uint8Array) => transcribeMoonshine(wav),
  };
}
