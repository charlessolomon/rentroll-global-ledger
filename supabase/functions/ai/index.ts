import Anthropic from "npm:@anthropic-ai/sdk@^0.70.0";
import { createClient } from "npm:@supabase/supabase-js@^2.49.4";
import { FEATURE_TOGGLE, PROMPTS, PROMPT_VERSION, SCHEMAS, type Feature } from "./prompts.ts";

/**
 * THE AI FEATURES.
 *
 * This runs as a Supabase Edge Function rather than in the API service or the
 * browser, for one reason: ANTHROPIC_API_KEY lives in Supabase's secret store
 * and is never present in the frontend bundle, in the Render container, or in a
 * request the browser can make. The browser calls this function with its own
 * user JWT; the function holds the model key.
 *
 * FOUR GATES, IN ORDER, BEFORE ANY MODEL CALL:
 *
 *   1. JWT — verify_jwt is on in config.toml, and the caller's identity is read
 *      from the verified token, never from the body.
 *   2. MEMBERSHIP — the caller must belong to the organisation they name. This
 *      is checked with the caller's own token so RLS answers it, not with the
 *      service role.
 *   3. PERMISSION — `ai.use`, held by the caller's role.
 *   4. TOGGLE — the feature must be switched on for that organisation.
 *
 * Every output is written to `ai_drafts` before it is returned. That log is the
 * evidence a human reviewed the draft: `edited_before_send` records whether the
 * person changed it, and nothing here sends anything to anybody.
 */

const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY");
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;

/**
 * Claude Opus 5. Thinking is on by default on this model, and `effort` is the
 * cost lever — each prompt in prompts.ts declares its own, because drafting a
 * WhatsApp reminder does not need what summarising an application needs.
 */
const MODEL = "claude-opus-5";

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type, x-request-id",
  "access-control-allow-methods": "POST, OPTIONS",
};

interface RequestBody {
  organisationId: string;
  feature: Feature;
  /** What the model is given. Shape depends on the feature; see prompts.ts. */
  input: Record<string, unknown>;
  /** The record this draft concerns, so the log ties back to it. */
  subjectType?: string;
  subjectId?: string;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...CORS_HEADERS },
  });
}

function fail(code: string, message: string, status: number): Response {
  return json({ error: { code, message } }, status);
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (request.method !== "POST") {
    return fail("bad_request", "Use POST.", 405);
  }

  // A missing key is a configuration problem, not a user problem, and it must
  // say so plainly rather than surfacing as an opaque 500 on the sixth screen.
  if (!ANTHROPIC_API_KEY) {
    return fail(
      "unavailable",
      "AI features are not configured. Set ANTHROPIC_API_KEY with " +
        "`supabase secrets set ANTHROPIC_API_KEY=sk-ant-...`.",
      503,
    );
  }

  const authorization = request.headers.get("authorization");
  if (!authorization) return fail("unauthenticated", "Authentication required.", 401);

  let body: RequestBody;
  try {
    body = await request.json();
  } catch {
    return fail("bad_request", "Body must be JSON.", 400);
  }

  const spec = PROMPTS[body.feature];
  if (!spec) return fail("bad_request", `Unknown feature: ${body.feature}`, 400);
  if (!body.organisationId) return fail("bad_request", "organisationId is required.", 400);

  // ---- gates 2 and 3, as the caller ------------------------------------------
  //
  // The anon key plus the caller's Authorization header means every query below
  // runs under RLS as that person. A caller who is not a member of this
  // organisation simply reads no rows — the same "absent, not hidden" shape the
  // rest of the product uses for scope.

  const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false },
  });

  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData?.user) {
    return fail("unauthenticated", "That session is no longer valid.", 401);
  }
  const userId = userData.user.id;

  const { data: membership } = await supabase
    .from("memberships")
    .select("id, role_id, roles(key)")
    .eq("organisation_id", body.organisationId)
    .eq("user_id", userId)
    .maybeSingle();

  if (!membership) {
    return fail("forbidden", "You are not a member of this organisation.", 403);
  }

  const { data: permission } = await supabase
    .from("role_permissions")
    .select("permission")
    .eq("role_id", membership.role_id)
    .eq("permission", "ai.use")
    .maybeSingle();

  if (!permission) {
    return fail("forbidden", "Your role does not include AI features.", 403);
  }

  // ---- gate 4: the organisation's own toggle ---------------------------------

  const { data: settings } = await supabase
    .from("ai_settings")
    .select("*")
    .eq("organisation_id", body.organisationId)
    .maybeSingle();

  // No row means never configured, and the table's defaults are all true.
  const enabled = settings ? settings[FEATURE_TOGGLE[body.feature]] !== false : true;
  if (!enabled) {
    return fail("forbidden", "This AI feature is switched off for your organisation.", 403);
  }

  // ---- the model call --------------------------------------------------------

  const anthropic = new Anthropic({ apiKey: ANTHROPIC_API_KEY });

  let output: string;
  let stopReason: string | null = null;
  let structured: unknown = null;

  try {
    const response = await anthropic.beta.messages.create({
      model: MODEL,
      max_tokens: spec.maxTokens,
      system: spec.system,
      output_config: {
        effort: spec.effort,
        // Structured features get a schema so the caller receives fields rather
        // than prose it would otherwise have to parse.
        ...(SCHEMAS[body.feature]
          ? { format: { type: "json_schema", schema: SCHEMAS[body.feature] } }
          : {}),
      },
      // Claude Opus 5's safety classifiers can decline a request outright. A
      // benign one occasionally trips them, and this routes such a request to
      // Anthropic's recommended fallback by refusal category rather than
      // handing the agent a dead end mid-draft.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      messages: [
        {
          role: "user",
          content: JSON.stringify(body.input, null, 2),
        },
      ],
    });

    stopReason = response.stop_reason;

    // CHECK stop_reason BEFORE READING content. On a refusal the content array
    // is empty (declined before output) or partial (declined mid-stream), and
    // indexing content[0] would throw on a perfectly successful HTTP 200.
    if (response.stop_reason === "refusal") {
      return fail(
        "refused",
        "The model declined to draft this. Write it yourself, or rephrase and try again.",
        422,
      );
    }

    output = response.content
      .filter((block) => block.type === "text")
      .map((block) => (block as { text: string }).text)
      .join("\n")
      .trim();

    if (!output) {
      return fail("unavailable", "The model returned nothing. Try again.", 502);
    }

    // A schema'd feature returns JSON. Parse it here so every caller gets the
    // same shape, and fail loudly rather than handing back a string that looks
    // like an answer but is not one.
    if (SCHEMAS[body.feature]) {
      try {
        structured = JSON.parse(output);
      } catch {
        return fail("unavailable", "The model did not return the expected fields.", 502);
      }
    }
  } catch (error) {
    // Typed exceptions, most specific first — a rate limit is worth retrying
    // and a bad request is not, and the caller needs to know which.
    if (error instanceof Anthropic.RateLimitError) {
      return fail("rate_limited", "AI is busy. Try again in a moment.", 429);
    }
    if (error instanceof Anthropic.AuthenticationError) {
      return fail("unavailable", "The AI credential is not valid.", 503);
    }
    if (error instanceof Anthropic.BadRequestError) {
      return fail("bad_request", `The request was rejected: ${error.message}`, 400);
    }
    if (error instanceof Anthropic.APIConnectionError) {
      return fail("unavailable", "Could not reach the AI service.", 503);
    }
    console.error("ai function failed", error);
    return fail("internal", "The draft could not be produced.", 500);
  }

  // ---- the draft log ---------------------------------------------------------
  //
  // Written as the caller, so the row lands in their organisation under RLS and
  // is attributed to them. A failure to log is NOT allowed to swallow the
  // draft the person is waiting for — it is reported and the draft still
  // returns, because losing their work to a logging problem is the worse
  // outcome.

  const { data: draft, error: draftError } = await supabase
    .from("ai_drafts")
    .insert({
      organisation_id: body.organisationId,
      feature: body.feature,
      subject_type: body.subjectType ?? null,
      subject_id: body.subjectId ?? null,
      model: MODEL,
      prompt_version: PROMPT_VERSION,
      output,
      created_by: userId,
    })
    .select("id")
    .maybeSingle();

  if (draftError) console.error("ai_drafts insert failed", draftError);

  return json({
    draftId: draft?.id ?? null,
    feature: body.feature,
    model: MODEL,
    promptVersion: PROMPT_VERSION,
    output,
    /** Present only for schema'd features (triage, portfolio query). */
    structured,
    stopReason,
    /** Always true. Every output here is a draft a person edits and sends. */
    aiDrafted: true,
  });
});
