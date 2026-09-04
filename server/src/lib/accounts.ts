import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "../env.js";
import { badRequest, internal } from "./errors.js";

/**
 * Creating and finding sign-in accounts.
 *
 * THIS MODULE HOLDS THE SERVICE ROLE KEY, for the same reason storage.ts does
 * and under the same rule: nothing here takes a caller-supplied identifier and
 * acts on it beyond the one operation the caller has already been authorised
 * for. It creates and looks up accounts by email and does nothing else — no
 * password reads, no token minting, no deletion.
 *
 * WHY THE ADMIN API RATHER THAN INSERTING INTO auth.users. GoTrue scans
 * confirmation_token, recovery_token, email_change and email_change_token_new
 * into non-nullable Go strings. A hand-written INSERT leaves them NULL, which
 * is legal in the schema, and every subsequent sign-in then fails with a 500
 * that names none of those columns. supabase/seed.sql fills them by hand
 * because a fixture file has no HTTP client; a running service does, and the
 * admin API cannot make that mistake.
 *
 * An account is a PLATFORM object, not an organisation's. One person may be a
 * tenant of one agency and an agent at another under the same address, so the
 * account is looked up before it is created and adopted when it exists. The
 * membership — which is per organisation — is what actually grants anything.
 */

let client: SupabaseClient | null = null;

function admin(): SupabaseClient {
  if (!client) {
    client = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return client;
}

export interface Account {
  id: string;
  email: string;
  /** True when this call created the account rather than finding it. */
  created: boolean;
  /** True when an invitation email was dispatched by GoTrue. */
  invited: boolean;
}

/**
 * Finds an account by email address.
 *
 * listUsers pages, and the page size is capped, so this walks until it finds a
 * match or runs out. The ceiling is deliberate: an unbounded loop against a
 * paging API is a way to hang a request thread on a bad response.
 */
async function findByEmail(email: string): Promise<{ id: string; email: string } | null> {
  const normalised = email.trim().toLowerCase();

  for (let page = 1; page <= 50; page += 1) {
    const { data, error } = await admin().auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw internal(`Could not look up the account: ${error.message}`);

    const hit = data.users.find((user) => user.email?.toLowerCase() === normalised);
    if (hit?.email) return { id: hit.id, email: hit.email };

    if (data.users.length < 200) return null;
  }

  return null;
}

/**
 * Returns the account for this address, inviting one into existence if there
 * is none.
 *
 * THE INVITATION IS SENT BY SUPABASE, through the project's own SMTP settings.
 * With none configured, GoTrue refuses rather than silently dropping the mail,
 * and that refusal is surfaced here as a 400 naming the cause — an invitation
 * that was never sent must not read as an invitation that was.
 *
 * Note the separation from this product's own notification transports
 * (RESEND_API_KEY / SMTP_*, see lib/notify.ts). Those carry rent reminders and
 * receipts. Auth mail is GoTrue's, configured in the Supabase dashboard, and
 * the two are independent: rent reminders can be working perfectly while
 * invitations bounce.
 */
export async function findOrInviteAccount(
  email: string,
  name: string,
  redirectTo?: string,
): Promise<Account> {
  const normalised = email.trim().toLowerCase();

  const existing = await findByEmail(normalised);
  if (existing) {
    return { id: existing.id, email: existing.email, created: false, invited: false };
  }

  const { data, error } = await admin().auth.admin.inviteUserByEmail(normalised, {
    data: { name },
    ...(redirectTo ? { redirectTo } : {}),
  });

  if (error) {
    // 422 from GoTrue means the address already exists — a race with another
    // invitation for the same person. Re-read rather than failing the caller.
    const raced = await findByEmail(normalised);
    if (raced) {
      return { id: raced.id, email: raced.email, created: false, invited: false };
    }

    throw badRequest(
      `The invitation to ${normalised} could not be sent: ${error.message}. ` +
        `Supabase sends invitations through the project's own SMTP settings ` +
        `(Dashboard -> Authentication -> Emails); with none configured, no ` +
        `invitation can leave.`,
      { email: normalised },
    );
  }

  const user = data.user;
  if (!user?.email) throw internal("The account was created without an email address.");

  return { id: user.id, email: user.email, created: true, invited: true };
}
