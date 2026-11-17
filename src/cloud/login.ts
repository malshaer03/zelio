import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import type { CloudConfig } from "./config.js";
import { defaultCredentialsPath, saveCredentials, type Credentials } from "./credentials.js";
import { createPkce, type Pkce } from "./pkce.js";
import { exchangeCode } from "./token.js";

/**
 * The loopback half of `zelio login`.
 *
 * A browser is opened at the issuer's authorize endpoint with a PKCE challenge;
 * the provider sends the browser back to a listener that only this process
 * knows about, on 127.0.0.1. That listener sees one request, verifies `state`,
 * exchanges the code and then stops listening.
 */

export interface LoginOptions {
  openBrowser?: (url: string) => void;
  fetchImpl?: typeof fetch;
  credentialsFile?: string;
  ports?: number[];
  timeoutMs?: number;
  /**
   * Where to send this tab after the callback succeeds. The board passes its
   * own URL so the login tab becomes the board instead of dead-ending on a
   * "close this tab" page and relying on a popup that a browser may block.
   */
  returnTo?: string;
  /**
   * Check the new token before the browser is sent anywhere. Throwing here
   * keeps a rejected session off the board and leaves nothing in the
   * credentials file.
   */
  validate?: (credentials: Credentials) => Promise<void>;
}

export interface LoginSession {
  url: string;
  port: number;
  /** Exposed for tests; it is not a secret. */
  state: string;
  result: Promise<Credentials>;
  close(): Promise<void>;
}

export async function startLogin(
  config: CloudConfig,
  options: LoginOptions = {},
): Promise<LoginSession> {
  const pkce = createPkce();
  const { server, port } = await listen(options.ports ?? config.ports);
  const redirectUri = `http://127.0.0.1:${port}/callback`;
  const url = authorizeUrl(config, redirectUri, pkce);

  let resolveResult!: (credentials: Credentials) => void;
  let rejectResult!: (error: Error) => void;
  const result = new Promise<Credentials>((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });

  let settled = false;
  const settle = (error: Error | null, credentials?: Credentials) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    if (error) rejectResult(error);
    else if (credentials) resolveResult(credentials);
  };

  const timer = setTimeout(
    () => settle(new Error("Timed out waiting for the browser. Run `zelio login` again.")),
    options.timeoutMs ?? 300_000,
  );
  timer.unref();

  async function handleCallback(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const callback = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
    if (callback.pathname !== "/callback") {
      respond(response, 404, "Not found.");
      return;
    }

    const error = callback.searchParams.get("error");
    const state = callback.searchParams.get("state");
    const code = callback.searchParams.get("code");

    if (error) {
      respond(response, 400, "Sign-in was cancelled.");
      settle(new Error(`Authorization was not granted (${error}).`));
      return;
    }

    if (state !== pkce.state) {
      respond(response, 400, "This callback did not match the sign-in request.");
      settle(new Error("The callback state did not match, so the login was discarded."));
      return;
    }

    if (!code) {
      respond(response, 400, "The callback had no authorization code.");
      settle(new Error("The callback had no authorization code."));
      return;
    }

    try {
      const credentials = await exchangeCode(
        config,
        { code, verifier: pkce.verifier, redirectUri },
        options.fetchImpl,
      );
      // Validate before saving or redirecting: a token this API refuses must
      // not be written down, and the browser must not land on the board.
      await options.validate?.(credentials);
      saveCredentials(credentials, options.credentialsFile ?? defaultCredentialsPath());
      if (options.returnTo) {
        response.writeHead(302, {
          location: options.returnTo,
          "cache-control": "no-store",
        });
        response.end();
      } else {
        respond(response, 200, "Signed in. Close this tab and return to the terminal.");
      }
      settle(null, credentials);
    } catch (cause) {
      respond(response, 500, "Sign-in failed. The terminal has the error.");
      settle(cause instanceof Error ? cause : new Error(String(cause)));
    }
  }

  server.on("request", (request, response) => {
    void handleCallback(request, response).catch((error: unknown) =>
      settle(error instanceof Error ? error : new Error(String(error))),
    );
  });

  options.openBrowser?.(url);

  return {
    url,
    port,
    state: pkce.state,
    result,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

/** Tries each port in order. A stale login from a previous run is the usual conflict. */
async function listen(ports: number[]): Promise<{ server: Server; port: number }> {
  let lastError: Error | null = null;

  for (const candidate of ports) {
    const server = createServer();
    try {
      // Ports are tried one at a time on purpose: the first free one wins.
      // oxlint-disable-next-line no-await-in-loop
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => {
          server.removeListener("listening", onListening);
          reject(error);
        };
        const onListening = () => {
          server.removeListener("error", onError);
          resolve();
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(candidate, "127.0.0.1");
      });

      const address = server.address() as AddressInfo;
      return { server, port: address.port };
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      // Close this attempt before the next one.
      // oxlint-disable-next-line no-await-in-loop
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }
  }

  throw new Error(
    `No free callback port (tried ${ports.join(", ") || "none"}): ${lastError?.message ?? "unknown error"}. Another login may be running.`,
  );
}

function authorizeUrl(config: CloudConfig, redirectUri: string, pkce: Pkce): string {
  const url = new URL(`${config.issuer}/oauth2/authorize`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  // `profile email` let the board show who is signed in, from the issuer's userinfo.
  url.searchParams.set("scope", "openid profile email offline_access");
  url.searchParams.set("state", pkce.state);
  url.searchParams.set("code_challenge", pkce.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("resource", config.resource);
  return url.toString();
}

function respond(response: ServerResponse, status: number, message: string): void {
  const html = [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8"><title>Zelio</title></head>',
    '<body style="margin:0;background:#08090a;color:#ececef;font-family:system-ui,sans-serif">',
    '<main style="display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px">',
    `<p style="font-size:15px">${escapeHtml(message)}</p>`,
    "</main></body></html>",
  ].join("");

  response.writeHead(status, { "content-type": "text/html; charset=utf-8", connection: "close" });
  response.end(html);
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}
