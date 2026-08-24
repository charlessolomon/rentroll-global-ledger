import { EdgeAiProvider } from "./ai-edge.js";
import type { AiProvider } from "./ai.js";

/**
 * THE SWAP, in one function — and there is now only one thing to swap to.
 *
 * Every AI feature in this product runs on the `ai` Supabase Edge Function.
 * This service holds no model credential and contains no model client: the key
 * lives in Supabase's secret store, and the only way to reach Anthropic from
 * here is an authenticated HTTP call to that function.
 *
 * That is a deliberate narrowing. There were previously two other paths — an
 * in-process Anthropic SDK client and a deterministic mock — and having three
 * meant the answer to "what actually produced this draft?" depended on which
 * environment variable happened to be set. One path is one answer.
 *
 * THE PROVIDER IS PER-REQUEST, not a singleton, because it forwards the
 * CALLER'S OWN bearer token. The Edge Function re-checks membership, the
 * `ai.use` permission and the organisation's per-feature toggle against that
 * token, so a bug in this service cannot be used to generate against an
 * organisation the caller cannot reach.
 */
export function aiProvider(authorization: string, organisationId: string): AiProvider {
  return new EdgeAiProvider(authorization, organisationId);
}

/** Surfaced on the AI settings screen so an admin can see what is answering. */
export function aiProviderName(): string {
  return "Claude, via the Supabase Edge Function";
}
