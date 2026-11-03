import { spawn, type ChildProcess } from "node:child_process";
import { constants } from "node:fs";
import {
  access,
  mkdir,
  mkdtemp,
  open,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

/**
 * Dictation with nothing between the microphone and the machine.
 *
 * The shape is a binary and a model file: `whisper-cli` reads a WAV and writes
 * the words next to it, and this module owns the parts a UI should not have to
 * think about — finding the binary, fetching the model once, and killing a run
 * that hangs. No service, no key, and the audio never leaves the machine,
 * which is the only version of this that belongs in a tool that already refuses
 * to ship a repo anywhere.
 *
 * The binary is deliberately not bundled. A universal build plus a model is
 * larger than the rest of Zelio, and `npx zelio` should not grow a 150 MB
 * download for something most people will never press. The model is the one
 * piece fetching can fix on demand; the binary is a sentence that names the
 * fix. Everything has an environment override, because the interesting
 * question is rarely "which Homebrew version" but "the build I already have,
 * over there".
 */

/** The smallest model that gets repo jargon right once the prompt names it. */
export const MODEL_FILE = "ggml-base.en.bin";
const MODEL_URL = `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${MODEL_FILE}`;

/**
 * Every ggml file starts with the magic `ggml`, little-endian. A file that is
 * not one is a CDN error page, and handing that to whisper as a 142 MB
 * paragraph of HTML turns a download failure into a segfault.
 */
const MODEL_MAGIC = "lmgg";
const MODEL_MIN_BYTES = 1_000_000;

/** A description, not a meeting. Eight megabytes is already four minutes. */
export const MAX_AUDIO_BYTES = 8 * 1024 * 1024;

/**
 * The words whisper should expect to hear. Without it, a sentence about this
 * app comes back as "Zileo should show ... full requests", and the person has
 * to fix two words before the planner ever sees them. It is a bias, not a
 * grammar: speech outside this list still transcribes.
 */
const DEFAULT_PROMPT =
  "Zelio, a kanban board for coding agents: tickets, worktrees, pull requests, the sidebar.";

export interface VoiceStatus {
  /** Can transcribe right now: binary present and model whole. */
  ready: boolean;
  /** The whisper.cpp binary that will run, when one was found. */
  bin: string | null;
  /** `whisper-server`, when installed: the same model, kept warm between phrases. */
  server: string | null;
  /** The model on disk, when it is there. */
  model: string | null;
  /** The model is the only thing missing, so fetching it would make voice work. */
  canPrepare: boolean;
  /** Why voice is not ready, in words that name the fix. */
  reason: string | null;
  /** Which recognizer is behind this status. */
  engine?: "whisper" | "moonshine";
  /** Bytes fetched so far, while an install is running. */
  progress?: { received: number; total: number } | null;
}

export type VoiceFailure = "unavailable" | "timeout" | "failed" | "crashed";

export class VoiceError extends Error {
  kind: VoiceFailure;

  constructor(kind: VoiceFailure, message: string) {
    super(message);
    this.name = "VoiceError";
    this.kind = kind;
  }
}

export interface Voice {
  status(): Promise<VoiceStatus>;
  prepare(): Promise<VoiceStatus>;
  transcribe(wav: Uint8Array): Promise<string>;
}

export interface TranscribeOptions {
  /** Nothing longer than two minutes is a ticket description. */
  timeoutMs?: number;
  /** Spoken language. `auto` costs a second and guesses on short clips. */
  language?: string;
  /** Words to bias the decoder toward; see DEFAULT_PROMPT. */
  prompt?: string;
  /**
   * Hand the work to Metal. A build that cannot allocate there aborts before it
   * decodes anything, so that failure is a retry on the CPU, not an error.
   */
  gpu?: boolean;
}

/**
 * Builds that abort on Metal, by binary path. The failure is a property of the
 * installed build, not of the utterance, so it is remembered for the process:
 * the first press pays for the discovery, the rest go straight to the CPU.
 */
const cpuOnly = new Set<string>();

function voiceDir(): string {
  return process.env.ZELIO_VOICE_DIR?.trim() || join(homedir(), ".zelio", "voice");
}

function modelPath(): string {
  return process.env.ZELIO_WHISPER_MODEL?.trim() || join(voiceDir(), MODEL_FILE);
}

async function isExecutable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The first of `paths` that can run, in the order given. */
async function firstExecutable(paths: string[]): Promise<string | null> {
  const checked = await Promise.all(
    paths.map(async (path) => ((await isExecutable(path)) ? path : null)),
  );
  return checked.find((path): path is string => path !== null) ?? null;
}

async function sizeOf(path: string): Promise<number | null> {
  try {
    const info = await stat(path);
    return info.isFile() ? info.size : null;
  } catch {
    return null;
  }
}

const BINARY_NAMES =
  process.platform === "win32" ? ["whisper-cli.exe", "whisper.exe"] : ["whisper-cli", "whisper"];

const SERVER_NAMES = process.platform === "win32" ? ["whisper-server.exe"] : ["whisper-server"];

/**
 * The binary, in the order that respects the person: an explicit override, then
 * whatever is already on the path (a Homebrew or distro install), then a build
 * an earlier run left in the managed directory.
 */
async function findBinary(): Promise<string | null> {
  const override = process.env.ZELIO_WHISPER_BIN?.trim();
  if (override) return (await isExecutable(override)) ? override : null;

  const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  const onPath = BINARY_NAMES.flatMap((name) => dirs.map((dir) => join(dir, name)));
  const found = await firstExecutable(onPath);
  if (found) return found;

  return firstExecutable(BINARY_NAMES.map((name) => join(voiceDir(), name)));
}

/**
 * The server binary, when it exists. It is the faster path and the optional
 * one: `whisper-cli` alone is a complete install, and everything falls back to
 * it.
 */
async function findServer(): Promise<string | null> {
  const override = process.env.ZELIO_WHISPER_SERVER_BIN?.trim();
  if (override) return (await isExecutable(override)) ? override : null;

  const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  return firstExecutable(SERVER_NAMES.flatMap((name) => dirs.map((dir) => join(dir, name))));
}

export async function voiceStatus(): Promise<VoiceStatus> {
  const bin = await findBinary();
  const server = await findServer();
  const path = modelPath();
  const bytes = await sizeOf(path);
  const model = bytes !== null && bytes >= MODEL_MIN_BYTES ? path : null;
  const installed = bin !== null || server !== null;

  return {
    ready: installed && model !== null,
    bin,
    server,
    model,
    canPrepare: installed && model === null,
    reason: installed
      ? null
      : "whisper.cpp is not installed — `brew install whisper-cpp`, or point ZELIO_WHISPER_BIN at whisper-cli",
  };
}

/** Two presses on the same button are one download, not two. */
let fetching: Promise<void> | null = null;

async function downloadModel(target: string): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  const response = await fetch(MODEL_URL);
  if (!response.ok || !response.body) {
    throw new VoiceError("unavailable", `could not download the speech model (${response.status})`);
  }

  // `.part` and a rename, so an interrupted download is never mistaken for a
  // model: the size check would pass and whisper would read half a file.
  const partial = `${target}.part`;
  const file = await open(partial, "w");
  try {
    for await (const chunk of response.body) await file.write(chunk);
  } finally {
    await file.close();
  }

  try {
    const handle = await open(partial, "r");
    const head = Buffer.alloc(4);
    try {
      await handle.read(head, 0, 4, 0);
    } finally {
      await handle.close();
    }
    const size = await sizeOf(partial);
    if (head.toString("latin1") !== MODEL_MAGIC || size === null || size < MODEL_MIN_BYTES) {
      throw new VoiceError("failed", "the speech model download was not a model — try again");
    }
    await rename(partial, target);
  } catch (cause) {
    await rm(partial, { force: true });
    throw cause;
  }
}

export async function prepareVoice(): Promise<VoiceStatus> {
  const current = await voiceStatus();
  if (current.ready || !current.canPrepare) return current;

  fetching ??= downloadModel(modelPath()).finally(() => {
    fetching = null;
  });
  await fetching;
  return voiceStatus();
}

interface Run {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
}

function spawnWhisper(bin: string, args: string[], timeoutMs: number): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new VoiceError("timeout", "the transcription took too long"));
    }, timeoutMs);

    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 8000) stderr += chunk.toString();
    });
    child.on("error", (cause) => {
      clearTimeout(timer);
      reject(new VoiceError("failed", `could not run ${bin}: ${cause.message}`));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stderr });
    });
  });
}

/**
 * Whisper logs progress and timings to stderr and puts the sentence in a `.txt`
 * beside the audio. Reading that file is steadier than parsing a log that has
 * changed shape three times. `-ng` is how a caller opts out of Metal.
 */
function runWhisper(
  bin: string,
  model: string,
  input: string,
  out: string,
  options: TranscribeOptions,
  gpu: boolean,
): Promise<Run> {
  const args = [
    "-m",
    model,
    "-f",
    input,
    "-l",
    options.language || "en",
    "-nt",
    "-np",
    "-otxt",
    "-of",
    out,
  ];
  if (options.prompt) args.push("--prompt", options.prompt);
  if (!gpu) args.push("-ng");

  return spawnWhisper(bin, args, options.timeoutMs ?? 120_000);
}

/** An abort, not an error: the Metal backend cannot allocate on this build. */
function crashed(run: Run): boolean {
  return (
    run.signal === "SIGABRT" || run.code === 134 || run.signal === "SIGSEGV" || run.code === 139
  );
}

function failure(run: Run): VoiceError {
  return new VoiceError(
    crashed(run) ? "crashed" : "failed",
    `whisper.cpp exited ${run.code ?? run.signal}: ${tail(run.stderr)}`,
  );
}

/**
 * Whisper's non-speech tags are real output on silence and on noise:
 * `[BLANK_AUDIO]`, `(wind blowing)`. They are not words the person said, and
 * handing them to the planner would put them in a ticket.
 */
const NOISE =
  /\[(?:BLANK_AUDIO|MUSIC|APPLAUSE|SOUND|SILENCE|NOISE|INAUDIBLE)\]|\((?:music|laughs?|laughing|applause|silence|wind[^)]*|noise[^)]*)\)/gi;

export function parseTranscript(raw: string): string {
  return raw.replace(NOISE, " ").replace(/\s+/g, " ").trim();
}

export async function transcribe(
  wav: Uint8Array,
  options: TranscribeOptions = {},
): Promise<string> {
  const status = await voiceStatus();
  if (!status.bin || !status.model) {
    throw new VoiceError(
      "unavailable",
      status.reason ??
        (status.canPrepare ? "the speech model is not downloaded yet" : "voice is not set up"),
    );
  }

  const dir = await mkdtemp(join(tmpdir(), "zelio-voice-"));
  try {
    const input = join(dir, "speech.wav");
    const out = join(dir, "speech");
    await writeFile(input, wav);

    let gpu = options.gpu !== false && !cpuOnly.has(status.bin);
    let run = await runWhisper(status.bin, status.model, input, out, options, gpu);
    if (run.code !== 0 && gpu && crashed(run)) {
      cpuOnly.add(status.bin);
      gpu = false;
      run = await runWhisper(status.bin, status.model, input, out, options, gpu);
    }
    if (run.code !== 0) throw failure(run);

    const raw = await readFile(`${out}.txt`, "utf8").catch(() => null);
    if (raw === null) {
      throw new VoiceError("failed", "whisper.cpp produced no text");
    }
    return parseTranscript(raw);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A port the kernel says is free, released before the child takes it. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.unref();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

/** The last lines of a failed child's stderr, for an error someone can read. */
function tail(stderr: string): string {
  return stderr
    .trim()
    .split("\n")
    .filter((line) => line.trim())
    .slice(-2)
    .join(" ")
    .slice(0, 300);
}

/**
 * One phrase over HTTP to a `whisper-server` that already has the model loaded.
 *
 * The multipart field names are the server's, not ours: `file`,
 * `response_format`, `language`, `prompt`. It answers with the same text the
 * CLI would have written to disk, which is why both paths share
 * `parseTranscript`.
 */
export async function askWhisperServer(
  port: number,
  wav: Uint8Array,
  options: TranscribeOptions = {},
): Promise<string> {
  const form = new FormData();
  form.append("file", new Blob([wav.slice()], { type: "audio/wav" }), "speech.wav");
  form.append("response_format", "json");
  form.append("language", options.language || "en");
  if (options.prompt) form.append("prompt", options.prompt);

  const response = await fetch(`http://127.0.0.1:${port}/inference`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(options.timeoutMs ?? 120_000),
  });
  if (!response.ok) {
    throw new VoiceError("failed", `whisper-server answered ${response.status}`);
  }
  const body = (await response.json()) as { text?: unknown };
  return parseTranscript(typeof body.text === "string" ? body.text : "");
}

function waitForServer(port: number, child: ChildProcess, stderr: () => string): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: VoiceError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off("exit", onExit);
      if (error) reject(error);
      else resolve();
    };
    const onExit = () => {
      finish(new VoiceError("failed", `whisper-server exited: ${tail(stderr())}`));
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(new VoiceError("timeout", "whisper-server did not start"));
    }, 15_000);

    child.once("exit", onExit);
    const probe = async () => {
      if (settled) return;
      try {
        const response = await fetch(`http://127.0.0.1:${port}/health`, {
          signal: AbortSignal.timeout(500),
        });
        if (response.ok) {
          finish();
          return;
        }
      } catch {
        // Not listening yet; the next probe is 100 ms away.
      }
      if (!settled) setTimeout(probe, 100);
    };
    void probe();
  });
}

/**
 * `whisper-server`, started on first use and kept warm.
 *
 * Loading the model is the largest fixed cost of a phrase — around a second on
 * an M1 Pro, and a spoken phrase is often shorter than that. One process that
 * loads it once turns each phrase into a single HTTP round trip.
 *
 * Metal is off by default here even where it works: a build whose backend
 * cannot allocate aborts on startup, and an abort in front of the person is
 * much worse than a slower decode. `ZELIO_WHISPER_GPU=1` opts in.
 */
class WarmWhisper {
  private child: ChildProcess | null = null;
  private port = 0;
  private starting: Promise<number> | null = null;
  private hooked = false;

  constructor(private readonly options: TranscribeOptions) {}

  /** Start it if it is not running; the port to POST to. */
  async ready(binary: string, model: string): Promise<number> {
    if (this.child && this.port > 0) return this.port;
    if (this.starting) return this.starting;
    this.starting = this.start(binary, model).finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async start(binary: string, model: string): Promise<number> {
    const port = await freePort();
    const args = ["--model", model, "--host", "127.0.0.1", "--port", String(port), "-t", "4"];
    if (process.env.ZELIO_WHISPER_GPU !== "1") args.push("-ng");

    const child = spawn(binary, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 4000) stderr += chunk.toString();
    });
    child.once("exit", () => {
      if (this.child === child) {
        this.child = null;
        this.port = 0;
      }
    });
    // The app's lifetime owns it: nothing should outlive a quit.
    child.unref();

    if (!this.hooked) {
      this.hooked = true;
      process.once("exit", () => {
        try {
          this.child?.kill("SIGTERM");
        } catch {
          // Already gone.
        }
      });
    }

    this.child = child;
    this.port = port;
    await waitForServer(port, child, () => stderr);
    return port;
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.child = null;
    this.port = 0;
    if (!child) return;
    await new Promise<void>((resolve) => {
      const done = () => resolve();
      child.once("exit", done);
      child.kill("SIGTERM");
      setTimeout(done, 1_000);
    });
  }
}

export function createVoice(options: TranscribeOptions = {}): Voice {
  const settings: TranscribeOptions = {
    language: process.env.ZELIO_WHISPER_LANG?.trim() || "en",
    prompt: process.env.ZELIO_WHISPER_PROMPT?.trim() || DEFAULT_PROMPT,
    timeoutMs: Number(process.env.ZELIO_WHISPER_TIMEOUT_MS) || 120_000,
    gpu: process.env.ZELIO_WHISPER_GPU !== "0",
    ...options,
  };

  const warm = new WarmWhisper(settings);

  return {
    status: voiceStatus,
    prepare: prepareVoice,

    /**
     * Warm server first, CLI second. The server is an optimisation, not a
     * dependency: if it cannot start or answers badly, the phrase still gets
     * transcribed, one model load later.
     */
    async transcribe(wav: Uint8Array): Promise<string> {
      const status = await voiceStatus();
      if (!status.ready || !status.model) {
        throw new VoiceError("unavailable", status.reason ?? "voice is not set up");
      }

      if (status.server) {
        try {
          const port = await warm.ready(status.server, status.model);
          return await askWhisperServer(port, wav, settings);
        } catch (cause) {
          await warm.stop();
          if (!status.bin) {
            throw cause instanceof VoiceError
              ? cause
              : new VoiceError("failed", cause instanceof Error ? cause.message : String(cause));
          }
        }
      }

      if (!status.bin) throw new VoiceError("unavailable", "whisper.cpp is not installed");
      return transcribe(wav, settings);
    },
  };
}
