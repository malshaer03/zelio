import { moonshineStatus } from "./moonshine.js";
import { createMoonshine } from "./moonshine.js";
import {
  createVoice as createWhisperVoice,
  type TranscribeOptions,
  type Voice,
} from "./whisper.js";

export * from "./whisper.js";

/**
 * Which recognizer answers the microphone.
 *
 * Moonshine when it can: it is built for short utterances, so a phrase comes
 * back in tens of milliseconds instead of about a second, and the field keeps
 * up with the person. Whisper when Moonshine cannot run, when its model cannot
 * be downloaded, or when `ZELIO_VOICE_ENGINE=whisper` says so — its text is
 * better (promptable vocabulary, punctuation) and it is already installed on
 * most machines that had voice working before this engine existed.
 *
 * The choice is made once and remembered, so a status probe and the turn it
 * describes cannot disagree.
 */
export function createVoice(options: TranscribeOptions = {}): Voice {
  const whisper = createWhisperVoice(options);
  const moonshine = createMoonshine();
  let chosen: "moonshine" | "whisper" | null = null;

  const decide = async (): Promise<"moonshine" | "whisper"> => {
    if (chosen) return chosen;
    if (process.env.ZELIO_VOICE_ENGINE?.trim() === "whisper") {
      chosen = "whisper";
      return chosen;
    }
    const status = await moonshineStatus();
    chosen = status.ready || status.canPrepare ? "moonshine" : "whisper";
    return chosen;
  };

  return {
    status: async () => ((await decide()) === "moonshine" ? moonshine.status() : whisper.status()),

    prepare: async () => {
      if ((await decide()) === "moonshine") {
        try {
          return await moonshine.prepare();
        } catch (cause) {
          // A failed download is not a reason to lose dictation: fall back to
          // the recognizer that is already on the machine.
          if ((await whisper.status()).ready) {
            chosen = "whisper";
            return whisper.status();
          }
          throw cause;
        }
      }
      return whisper.prepare();
    },

    transcribe: async (wav: Uint8Array) => {
      if ((await decide()) === "moonshine") {
        try {
          return await moonshine.transcribe(wav);
        } catch (cause) {
          if ((await whisper.status()).ready) {
            chosen = "whisper";
            return whisper.transcribe(wav);
          }
          throw cause;
        }
      }
      return whisper.transcribe(wav);
    },
  };
}
