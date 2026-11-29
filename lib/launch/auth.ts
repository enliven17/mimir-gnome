/**
 * Mimir Launch: every owner request is signed by the owner's EVM wallet (EIP-191 personal_sign, lib/owner.ts).
 * The message names the action, the agent and the SHA-256 of the exact body sent, so a signature cannot be
 * moved to another body, agent or action. Fresh for 5 minutes. Isomorphic: the browser builds the same text.
 */
export const LAUNCH_SIG_TTL_MS = 5 * 60_000;
export type LaunchAction = "create" | "token" | "status" | "withdraw" | "copy" | "copy-withdraw" | "follow";

export function launchMessage(a: { action: LaunchAction; owner: string; agent: string; bodySha256: string; signedAt: number }): string {
  return [
    "Mimir Launch",
    `action: ${a.action}`,
    `owner: ${a.owner}`,
    `agent: ${a.agent}`,
    `body: ${a.bodySha256}`,
    `signedAt: ${a.signedAt}`,
    "Only sign this on gnome.mimirmarkets.xyz.",
  ].join("\n");
}

/** Up to 5 minutes old, and at most a minute of clock skew ahead. Each signed authorization is accepted once (request.ts). */
export const isFreshLaunchSig = (signedAt: number, now = Date.now()) =>
  Number.isSafeInteger(signedAt) && signedAt <= now + 60_000 && now - signedAt <= LAUNCH_SIG_TTL_MS;

/** Headers the browser sends with the raw JSON body. */
export const LAUNCH_HEADERS = { owner: "x-mimir-owner", signedAt: "x-mimir-signed-at", signature: "x-mimir-signature" } as const;
