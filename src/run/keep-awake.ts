import { spawn } from "node:child_process";

/**
 * Keeping the Mac awake while agents run.
 *
 * A run is a long stream from a model provider, so idle sleep is what ends it:
 * the process is suspended mid-turn, and by the time the lid is open again the
 * socket is dead and the card has to be started over. `caffeinate` holds the
 * assertion instead — but only while there is work. A board with nothing
 * running has no reason to keep a laptop out of sleep, and an assertion that
 * outlives its reason is how a machine ends up awake and empty in a bag.
 *
 * The lid is not ours to hold: closing it still sleeps the machine on Apple
 * Silicon and no assertion changes that. This buys the "walked away with the
 * lid open" case, which is the one that happens every day.
 *
 * The display is deliberately not held. Agent work needs the machine, not the
 * screen, and `-d` is what makes people believe caffeinate drains a battery.
 */

/** One held sleep assertion. Killing it lets the machine sleep again. */
export interface SleepAssertion {
  kill(): void;
}

/** Starts an assertion, or reports null when this machine cannot hold one. */
export type StartAssertion = () => SleepAssertion | null;

export interface KeepAwake {
  /** A run is live. Idempotent: a second report does not hold a second assertion. */
  hold(): void;
  /** Nothing is running. Idempotent, and never throws on an absent assertion. */
  release(): void;
  /** Whether the machine is currently being kept up. */
  holding(): boolean;
  /** The board is going away; drop the assertion and refuse new holds. */
  stop(): void;
}

/**
 * `-i` idle sleep, `-m` disk sleep, and `-w` our own pid so caffeinate exits
 * with the board. There is no `-d`: the display may sleep while a run works.
 */
export function caffeinateArgs(pid: number): string[] {
  return ["-i", "-m", "-w", String(pid)];
}

/** The real assertion: `caffeinate`, on macOS, tied to this process's lifetime. */
export function startCaffeinate(): SleepAssertion | null {
  if (process.platform !== "darwin") return null;
  try {
    const child = spawn("caffeinate", caffeinateArgs(process.pid), { stdio: "ignore" });
    // Without a listener a missing binary is an unhandled `error` event, and
    // the board would die over a convenience.
    child.on("error", () => {});
    child.unref();
    return { kill: () => void child.kill() };
  } catch {
    return null;
  }
}

/**
 * Holds one assertion at a time. A failed start is not fatal: the guard stays
 * empty and the next run tries again, because losing the board over a sleep
 * assertion would be a much worse trade than losing the assertion.
 */
export function createKeepAwake(start: StartAssertion = startCaffeinate): KeepAwake {
  let held: SleepAssertion | null = null;
  let stopped = false;

  return {
    hold() {
      if (stopped || held) return;
      try {
        held = start();
      } catch {
        held = null;
      }
    },
    release() {
      held?.kill();
      held = null;
    },
    holding() {
      return held !== null;
    },
    stop() {
      stopped = true;
      held?.kill();
      held = null;
    },
  };
}
