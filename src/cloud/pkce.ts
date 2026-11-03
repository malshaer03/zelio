import { createHash, randomBytes } from "node:crypto";

/**
 * PKCE, RFC 7636. The CLI is a public client: there is no secret, so the code
 * verifier is the only thing binding the token exchange to this process.
 */

export interface Pkce {
  verifier: string;
  challenge: string;
  state: string;
}

/** S256: base64url(sha256(verifier)), no padding. */
export function codeChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function createPkce(): Pkce {
  // 48 random bytes → a 64-character base64url verifier, inside the RFC's
  // 43–128 range and well above the entropy floor.
  const verifier = randomBytes(48).toString("base64url");
  return {
    verifier,
    challenge: codeChallenge(verifier),
    state: randomBytes(24).toString("base64url"),
  };
}
