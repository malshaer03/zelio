import { createServer } from "node:net";

/** How many ports past the default a second or third board may take. */
export const PORT_ATTEMPTS = 10;

/** Whether nothing is listening on `port` at 127.0.0.1 right now. */
export function portIsFree(port: number, host = "127.0.0.1"): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.unref();
    probe.once("error", () => resolve(false));
    probe.listen({ port, host, exclusive: true }, () => {
      probe.close(() => resolve(true));
    });
  });
}

/**
 * The port this board listens on. Each folder is its own board, so a second
 * `zelio` in another folder takes the next free port instead of crashing on
 * the first one's. A port the person named is theirs: when it is taken the
 * answer is null and the caller says so, rather than quietly moving it.
 *
 * The port has to be known before the app is built (its origin check names
 * it), so this probes rather than listens; a race with another process in the
 * gap still fails loudly at listen.
 */
export async function choosePort(
  preferred: number,
  explicit: boolean,
  isFree: (port: number) => Promise<boolean> = portIsFree,
): Promise<number | null> {
  if (explicit) return (await isFree(preferred)) ? preferred : null;
  for (let port = preferred; port < preferred + PORT_ATTEMPTS; port++) {
    // In order on purpose: the lowest free port wins, so boards land predictably.
    // oxlint-disable-next-line no-await-in-loop
    if (await isFree(port)) return port;
  }
  return null;
}
