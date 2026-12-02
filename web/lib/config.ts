// Shared constants for the axon v1 live demo. These are public testnet
// identifiers only — no credentials of any kind live in this codebase.

export const NS = "g17eyqvaxkmuz6lw4u24j2cnuld04q5wz0tz9rmv";
export const CORE = `gno.land/r/${NS}/axon/v1`;
export const VAULT = `gno.land/r/${NS}/axon_vault/v1`;
export const SUB = `gno.land/r/${NS}/axon_sub/v1`;

export const GNOWEB = `https://onyx.testnets.gno.land/r/${NS}/axon/v1`;
export const GNOWEB_VAULT = `https://onyx.testnets.gno.land/r/${NS}/axon_vault/v1`;
export const DEFAULT_RPC_URL = "https://rpc.onyx.testnets.gno.land:443";
export const CHAIN_ID = "onyx-1";

// Public, clearly-labeled demo secret for the Onyx testnet webhook demo.
// It is the same value the CLI demo scripts use on localhost. Production
// deployments must set AXON_WEBHOOK_SECRET instead.
export const DEMO_WEBHOOK_SECRET = "onyx-secret";

export function webhookSecret(): { secret: string; source: "env" | "demo-fallback" } {
  const env = process.env.AXON_WEBHOOK_SECRET;
  if (env && env.length > 0) return { secret: env, source: "env" };
  return { secret: DEMO_WEBHOOK_SECRET, source: "demo-fallback" };
}

export function helpLink(func: string, extra = ""): string {
  return `${GNOWEB}$help&func=${func}${extra}`;
}
