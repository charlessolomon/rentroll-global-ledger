import type { Queryable } from "./db.js";
import { forbidden, stepUpRequired } from "./errors.js";
import { env } from "../env.js";

export interface PlatformPrincipal {
  userId: string;
  assuranceLevel: string | undefined;
}

export async function isPlatformAdmin(client: Queryable, userId: string): Promise<boolean> {
  const { rows } = await client.query<{ platform_admin: boolean }>(
    "select platform_admin from public.users where id = $1",
    [userId],
  );
  return rows[0]?.platform_admin === true;
}

export async function requirePlatformAdmin(
  client: Queryable,
  principal: PlatformPrincipal,
): Promise<void> {
  if (!(await isPlatformAdmin(client, principal.userId))) {
    throw forbidden("This area is for platform owners.");
  }
}

export function requirePlatformAssurance(
  principal: PlatformPrincipal,
  enforced: boolean = env.REQUIRE_MFA_FOR_SENSITIVE_ACTIONS,
): void {
  if (!enforced) return;
  if (principal.assuranceLevel === "aal2") return;
  throw stepUpRequired(
    "Creating an organisation needs a second factor. Enrol one in your account settings and " +
      "sign in again.",
    { assuranceLevel: principal.assuranceLevel ?? "none" },
  );
}

export async function recordPlatformAction(
  client: Queryable,
  input: {
    actorUserId: string;
    action: string;
    organisationId?: string | null;
    detail?: Record<string, unknown>;
  },
): Promise<void> {
  await client.query(
    `insert into public.platform_audit (actor_user_id, action, organisation_id, detail)
     values ($1, $2, $3, $4::jsonb)`,
    [
      input.actorUserId,
      input.action,
      input.organisationId ?? null,
      JSON.stringify(input.detail ?? {}),
    ],
  );
}
