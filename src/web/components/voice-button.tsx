import { useEffect, useRef, useState } from "react";
import { Loader2, Mic, Square } from "lucide-react";

import { cn } from "../lib/utils";
import {
  MAX_RECORDING_MS,
  appendTranscript,
  startCapture,
  type Capture,
  type Dictation,
} from "../lib/voice";

/**
 * Hold a microphone to a text field without making it a project.
 *
 * Two speeds of text, one field. While the person is still talking, the phrase
 * so far is re-decoded every few hundred milliseconds and shown as the tail of
 * the sentence — a
 * preview, replaced each time it improves. When they pause, the phrase is cut,
 * decoded once more for its final wording, and folded into the part that no
 * longer changes. So the line grows word by word, and it never loses words a
 * pause has already confirmed.
 *
 * Nothing is committed twice: a preview is always the same audio, just longer,
 * which is what lets it be replaced without the sentence crawling backwards.
 *
 * One rule survives from the first version: words arrive in the field, they
 * never start the thing the field is for. Pressing this must be as reversible
 * as typing.
 */

type Phase = "idle" | "preparing" | "listening" | "finishing";

const message = (cause: unknown): string =>
  cause instanceof Error ? cause.message : "dictation failed";

/**
 * New audio worth re-decoding, in bytes of 16 kHz mono WAV. Whisper needs about
 * half a second of it to change its mind; Moonshine is fast enough that a
 * quarter of a second is already a different sentence, and waiting longer would
 * throw away the reason to use it.
 */
const PREVIEW_STEP = { whisper: 14_000, moonshine: 7_000 } as const;

/** How often to ask, per engine: as fast as the engine can answer. */
const PREVIEW_EVERY = { whisper: 650, moonshine: 350 } as const;

export function VoiceButton({
  dictation,
  disabled,
  suspended = false,
  value,
  onChange,
  onNote,
}: {
  dictation: Dictation;
  disabled: boolean;
  /** The field is off screen: the microphone closes, and the words so far stay. */
  suspended?: boolean;
  /** The field as it stands. Dictation appends to it; it does not own it. */
  value: string;
  onChange: (next: string) => void;
  onNote: (note: string | null) => void;
}) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [ready, setReady] = useState<boolean | null>(null);
  const [percent, setPercent] = useState<number | null>(null);
  const [engine, setEngine] = useState<keyof typeof PREVIEW_STEP>("whisper");
  const capture = useRef<Capture | null>(null);

  // What was in the field before the microphone opened; text confirmed at a
  // pause; and the phrase being spoken now, which may still change.
  const base = useRef("");
  const committed = useRef("");
  const preview = useRef("");
  // Bumped when a phrase is committed, so a preview already in flight cannot
  // re-open a sentence that has since been closed.
  const generation = useRef(0);
  const inFlight = useRef(false);
  const pending = useRef(0);
  const lastBytes = useRef(0);
  // One transcription at a time, in the order phrases were spoken.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const timeout = useRef<number | null>(null);
  // Read after each await in `begin`, which can outlive the field being on screen.
  const offScreen = useRef(suspended);
  offScreen.current = suspended;

  const paint = () => {
    const dictated = [committed.current, preview.current].filter(Boolean).join(" ");
    onChange(appendTranscript(base.current, dictated));
  };

  useEffect(() => {
    let live = true;
    void dictation
      .status()
      .then((status) => {
        if (!live) return;
        setReady(status.ready);
        setEngine(status.engine === "moonshine" ? "moonshine" : "whisper");
      })
      .catch(() => {
        if (live) setReady(false);
      });
    return () => {
      live = false;
    };
  }, [dictation]);

  // Installing is the one slow first run: a speech model is a hundred
  // megabytes, and a button that says nothing for thirty seconds reads as
  // broken. Poll the install for its byte count while it happens.
  useEffect(() => {
    if (phase !== "preparing") return;
    let live = true;
    const timer = window.setInterval(() => {
      void dictation
        .status()
        .then((status) => {
          if (!live) return;
          const progress = status.progress;
          setPercent(
            progress && progress.total > 0
              ? Math.min(99, Math.round((progress.received / progress.total) * 100))
              : null,
          );
        })
        .catch(() => undefined);
    }, 400);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [phase, dictation]);

  // Leaving the dialog mid-sentence should close the microphone, not leave a
  // light on and a recording nobody will ever stop.
  useEffect(
    () => () => {
      capture.current?.cancel();
      if (timeout.current !== null) window.clearTimeout(timeout.current);
    },
    [],
  );

  // The live half: while listening, keep asking what the phrase sounds like
  // now. Throttled by what is in flight and by how much new audio arrived, so a
  // slow machine shows text less often instead of falling behind.
  useEffect(() => {
    if (phase !== "listening") return;
    const timer = window.setInterval(() => {
      const active = capture.current;
      if (!active || inFlight.current || pending.current > 0) return;

      const wav = active.preview();
      if (!wav || wav.byteLength < lastBytes.current + PREVIEW_STEP[engine]) return;

      lastBytes.current = wav.byteLength;
      const mark = generation.current;
      inFlight.current = true;
      void dictation
        .transcribe(wav)
        .then((said) => {
          if (mark !== generation.current) return;
          preview.current = said.replace(/\s+/g, " ").trim();
          paint();
        })
        .catch(() => {
          // A preview that fails is not worth a red line: the phrase itself is
          // still coming, and that one reports its own failure.
        })
        .finally(() => {
          inFlight.current = false;
        });
    }, PREVIEW_EVERY[engine]);
    return () => window.clearInterval(timer);
  });

  const clearTimer = () => {
    if (timeout.current !== null) {
      window.clearTimeout(timeout.current);
      timeout.current = null;
    }
  };

  const finish = async () => {
    const active = capture.current;
    if (!active) return;
    capture.current = null;
    clearTimer();
    setPhase("finishing");
    try {
      await active.stop();
      await queue.current;
    } catch (cause) {
      onNote(message(cause));
    } finally {
      setPhase("idle");
    }
  };

  useEffect(() => {
    if (suspended) void finish();
  }, [suspended]);

  const begin = async () => {
    onNote(null);
    try {
      let status = await dictation.status();
      if (!status.ready && status.canPrepare) {
        setPhase("preparing");
        setPercent(null);
        status = await dictation.prepare();
      }
      if (!status.ready) {
        setReady(false);
        setPhase("idle");
        onNote(status.reason ?? "voice is not set up on this machine");
        return;
      }

      setReady(true);
      setEngine(status.engine === "moonshine" ? "moonshine" : "whisper");
      if (offScreen.current) {
        setPhase("idle");
        return;
      }
      base.current = value;
      committed.current = "";
      preview.current = "";
      lastBytes.current = 0;
      generation.current += 1;

      const started = await startCapture({
        onSegment: (wav) => {
          // A pause closed a phrase: the preview is superseded by decoding that
          // exact audio once, and the result is frozen.
          generation.current += 1;
          preview.current = "";
          lastBytes.current = 0;
          pending.current += 1;
          queue.current = queue.current
            .then(async () => {
              const said = await dictation.transcribe(wav);
              if (said) {
                committed.current = [committed.current, said].filter(Boolean).join(" ");
              }
              paint();
            })
            .catch((cause) => onNote(message(cause)))
            .finally(() => {
              pending.current = Math.max(0, pending.current - 1);
            });
        },
        onError: (cause) => onNote(message(cause)),
      });
      if (offScreen.current) {
        started.cancel();
        setPhase("idle");
        return;
      }
      capture.current = started;

      setPhase("listening");
      timeout.current = window.setTimeout(() => void finish(), MAX_RECORDING_MS);
    } catch (cause) {
      onNote(message(cause));
      setPhase("idle");
    }
  };

  const press = () => {
    if (phase === "listening") void finish();
    else if (phase === "idle") void begin();
  };

  const busy = phase === "preparing" || phase === "finishing";
  const label =
    phase === "listening"
      ? "Listening"
      : phase === "preparing"
        ? percent === null
          ? "Installing…"
          : `Installing ${percent}%`
        : phase === "finishing"
          ? "Finishing…"
          : "Dictate";

  return (
    <button
      type="button"
      onClick={press}
      disabled={disabled || busy}
      aria-pressed={phase === "listening"}
      aria-label={phase === "listening" ? "Stop dictating" : "Dictate the description"}
      title={
        ready === false
          ? "Voice needs whisper.cpp on this machine"
          : phase === "listening"
            ? "The words follow you as you speak · click to stop"
            : "Speak the description instead of typing it"
      }
      className={cn(
        "flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-[12.5px] transition-colors disabled:opacity-40",
        phase === "listening"
          ? "bg-danger-soft text-danger-ink"
          : "text-ink-soft hover:bg-picked hover:text-ink",
      )}
    >
      {busy ? (
        <Loader2 className="size-3.5 animate-spin" />
      ) : phase === "listening" ? (
        <span className="relative grid size-3.5 place-items-center">
          <span className="absolute inline-flex size-3.5 animate-ping rounded-full bg-red-400 opacity-60" />
          <Square className="size-3 fill-current" />
        </span>
      ) : (
        <Mic className="size-3.5" />
      )}
      {label !== "Dictate" && <span>{label}</span>}
    </button>
  );
}
