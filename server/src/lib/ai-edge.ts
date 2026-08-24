import { env } from "../env.js";
import { internal, unprocessable } from "./errors.js";
import type {
  AiFeature,
  AiProvider,
  AiRequest,
  AiResult,
  MaintenanceTriageFacts,
  PortfolioFilter,
  TriageSuggestion,
} from "./ai.js";

/**
 * THE EDGE AI PROVIDER.
 *
 * The single place this service talks to AI — and it does not talk to Anthropic
 * at all. It calls the `ai` Supabase Edge Function, which holds ANTHROPIC_API_KEY
 * in Supabase's secret store and makes the model call there.
 *
 * WHY THE KEY IS NOT HERE. This container is deployed to Render, restarts on
 * every push, and its environment is visible to anything that can read the
 * service's config. Keeping the model key in Supabase's secret store means the
 * API service can be compromised without the key going with it — and it means
 * there is exactly one place to rotate.
 *
 * THE CALLER'S OWN TOKEN IS FORWARDED, not a service credential. The Edge
 * Function independently re-checks membership, the `ai.use` permission and the
 * organisation's per-feature toggle. Those checks have already run here, so this
 * is defence in depth rather than the only gate — but forwarding the user's
 * token means a bug in this service cannot be used to generate against an
 * organisation the caller cannot reach.
 *
 * FACT-GATHERING STAYS IN THE API. Every figure a draft quotes was computed by a
 * SQL query in `numeric` before it got here. The Edge Function receives facts,
 * never a database connection, and is told not to do arithmetic — which is what
 * makes the number in the message the number in the ledger.
 */

interface EdgeResponse {
  output?: string;
  structured?: unknown;
  model?: string;
  promptVersion?: string;
  error?: { code?: string; message?: string };
}

export class EdgeAiProvider implements AiProvider {
  readonly name = "edge";

  /**
   * The caller's bearer token, forwarded verbatim, and the organisation the
   * request has already been authorised against. The organisation is passed
   * explicitly rather than dug out of the facts payload — the Edge Function
   * re-checks membership against it, so it must be the id this service
   * verified, never something that happened to be in the model's input.
   */
  constructor(
    private readonly authorization: string,
    private readonly organisationId: string,
  ) {}

  async generate(request: AiRequest): Promise<AiResult> {
    const feature = request.feature;
    const body = await this.call(feature, payloadFor(request));

    if (feature === "portfolio_query") {
      const parsed = (body.structured ?? {}) as {
        filters?: PortfolioFilter[];
        unsupported?: string[];
      };
      const filters = parsed.filters ?? [];
      const unsupported = parsed.unsupported ?? [];

      return {
        output:
          unsupported.length > 0
            ? `Applied ${filters.length} filter(s). Could not express: ${unsupported.join("; ")}`
            : `Applied ${filters.length} filter(s).`,
        model: body.model ?? "unknown",
        promptVersion: body.promptVersion ?? "edge",
        filters,
      };
    }

    if (!body.output) throw internal("The model returned nothing.");

    return {
      output: body.output,
      model: body.model ?? "unknown",
      promptVersion: body.promptVersion ?? "edge",
    };
  }

  async triage(facts: MaintenanceTriageFacts): Promise<TriageSuggestion & { model: string }> {
    const body = await this.call("maintenance_triage", { facts });
    const parsed = body.structured as TriageSuggestion | undefined;

    // A triage without its fields is not a partial success — it is a form the
    // agent cannot use. Fail rather than returning empty strings that look
    // like the model considered them and had nothing to say.
    if (!parsed?.category || !parsed.urgency || !parsed.trade) {
      throw unprocessable("The triage did not come back complete. Try again.");
    }

    return { ...parsed, model: body.model ?? "unknown" };
  }

  private async call(feature: AiFeature, input: Record<string, unknown>): Promise<EdgeResponse> {
    const url = `${env.SUPABASE_URL.replace(/\/$/, "")}/functions/v1/ai`;

    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: {
          authorization: this.authorization,
          apikey: env.SUPABASE_ANON_KEY,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          organisationId: this.organisationId,
          feature,
          input,
        }),
        // A model call is slow; the default is not. Well inside Render's own
        // request ceiling so the caller gets our error, not a proxy's.
        signal: AbortSignal.timeout(120_000),
      });
    } catch {
      throw internal("Could not reach the AI service.");
    }

    const body = (await response.json().catch(() => null)) as EdgeResponse | null;

    if (!response.ok) {
      // The Edge Function's own error envelope is already written for a person
      // — "this feature is switched off for your organisation" is more use than
      // "AI failed", so it is passed through rather than flattened.
      throw unprocessable(body?.error?.message ?? "The draft could not be produced.");
    }

    if (!body) throw internal("The AI service returned nothing readable.");
    return body;
  }
}

/** The request shape each feature sends, minus the discriminant. */
function payloadFor(request: AiRequest): Record<string, unknown> {
  switch (request.feature) {
    case "draft_message":
      return {
        facts: request.facts,
        tone: request.tone,
        language: request.language,
        channel: request.channel,
      };
    case "portfolio_query":
      return { question: request.question };
    default:
      return { facts: request.facts };
  }
}
