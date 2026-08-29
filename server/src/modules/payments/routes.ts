import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { randomUUID } from "node:crypto";
import { readAsUser, withElevated, withUser } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import { loadOrgContext, requireInternal, requirePermission } from "../../lib/access.js";
import { badRequest, notFound, unprocessable } from "../../lib/errors.js";
import { decryptSecret, encryptSecret, maskSecret, secretsAvailable } from "../../lib/secrets.js";
import {
  fromMinorUnits,
  gateway,
  gatewayForCurrency,
  peekReference,
  toMinorUnits,
  type GatewayKey,
} from "../../lib/payments.js";
import { env } from "../../env.js";

/**
 * ONLINE RENT COLLECTION.
 *
 * THE WEBHOOK IS THE ONLY TRUTH. A payer returning to the app with
 * `?status=success` has told us nothing — they can type that URL. Money is
 * recorded when the provider says so over a signed webhook, and at no other
 * moment. Every convenience that would shortcut this ends with a tenant
 * credited for a payment nobody made.
 *
 * SETTLEMENT WRITES THROUGH THE SAME LEDGER PATH as a payment keyed in by
 * hand. There is one definition of what a payment is, one allocation routine,
 * and therefore one place for allocation to be wrong.
 */

const params = z.object({ organisationId: z.string().uuid() });

const connectBody = z.object({
  gateway: z.enum(["stripe", "paystack"]),
  secretKey: z.string().trim().min(16).max(200),
  /** Paystack signs with the secret key itself; Stripe issues a separate one. */
  webhookSecret: z.string().trim().min(8).max(200).optional(),
  active: z.boolean().default(true),
});

const collectBody = z.object({
  tenancyId: z.string().uuid(),
  amount: z
    .string()
    .regex(/^\d{1,16}(\.\d{1,2})?$/, "Expected an amount with at most two decimal places.")
    .refine((v) => Number(v) > 0, "Amount must be greater than zero."),
  currency: z.enum(["NGN", "USD"]),
});


/**
 * Closes off an intent whose collection never started.
 *
 * Elevated because it runs on a failure path where the caller's transaction has
 * already ended, and because leaving intents open forever makes the "stale
 * created" index meaningless.
 */
async function failIntent(
  request: Parameters<typeof contextFrom>[0],
  organisationId: string,
  reference: string,
  reason: string,
): Promise<void> {
  await withElevated(
    contextFrom(request, organisationId),
    (client) =>
      client.query(
        `update public.payment_intents
            set state = 'failed', last_error = $2
          where reference = $1 and state = 'created'`,
        [reference, reason.slice(0, 500)],
      ),
    "Closing off an intent whose collection never started, so it is not left open forever.",
  );
}

export async function paymentRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  // ------------------------------------------------------------- connections

  /**
   * The connected accounts, with the credentials masked.
   *
   * There is deliberately no endpoint that returns a secret key. Once stored it
   * is write-only from the outside: an admin who has lost it re-enters it from
   * the provider's dashboard, which is where it belongs anyway.
   */
  app.get(
    "/organisations/:organisationId/payment-gateways",
    {
      schema: {
        params,
        response: {
          200: z.object({
            gateways: z.array(
              z.object({
                gateway: z.string(),
                secretKeyHint: z.string(),
                active: z.boolean(),
                connectedAt: z.string(),
              }),
            ),
            encryptionConfigured: z.boolean(),
          }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireInternal(context);
        requirePermission(context, "org.settings");

        const { rows } = await client.query<{
          gateway: string;
          secret_key_hint: string;
          active: boolean;
          created_at: string;
        }>(
          `select gateway, secret_key_hint, active, created_at
             from public.organisation_payment_gateways
            where organisation_id = $1
            order by gateway`,
          [organisationId],
        );

        return {
          gateways: rows.map((row) => ({
            gateway: row.gateway,
            secretKeyHint: row.secret_key_hint,
            active: row.active,
            connectedAt: new Date(row.created_at).toISOString(),
          })),
          // Surfaced so the settings screen can explain why connecting is
          // refused, rather than showing a failure with no cause.
          encryptionConfigured: secretsAvailable(),
        };
      });
    },
  );

  /**
   * Connect, or replace, an account.
   *
   * Behind `org.settings`, which also requires a second factor: a swapped
   * secret key redirects every future collection into someone else's account,
   * and it is the single most valuable write in this product.
   */
  app.put(
    "/organisations/:organisationId/payment-gateways",
    {
      schema: {
        params,
        body: connectBody,
        response: { 200: z.object({ gateway: z.string(), secretKeyHint: z.string() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const body = request.body;

      if (!secretsAvailable()) {
        throw unprocessable(
          "This deployment cannot store gateway credentials: SECRETS_ENCRYPTION_KEY " +
            "is not configured. Credentials are never stored in plaintext.",
        );
      }

      // Paystack signs webhooks with the secret key; Stripe issues a separate
      // signing secret and there is no sensible default for it.
      const webhookSecret =
        body.gateway === "paystack" ? (body.webhookSecret ?? body.secretKey) : body.webhookSecret;

      if (!webhookSecret) {
        throw badRequest(
          "Stripe requires a webhook signing secret (whsec_…) as well as the API key. " +
            "Without it a webhook cannot be verified and no payment can be recorded.",
        );
      }

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireInternal(context);
        requirePermission(context, "org.settings");

        const { rows } = await client.query<{ gateway: string; secret_key_hint: string }>(
          `insert into public.organisation_payment_gateways
             (organisation_id, gateway, secret_key_encrypted, webhook_secret_encrypted,
              secret_key_hint, active, connected_by)
           values ($1, $2, $3, $4, $5, $6, $7)
           on conflict (organisation_id, gateway) do update
             set secret_key_encrypted     = excluded.secret_key_encrypted,
                 webhook_secret_encrypted = excluded.webhook_secret_encrypted,
                 secret_key_hint          = excluded.secret_key_hint,
                 active                   = excluded.active,
                 connected_by             = excluded.connected_by
           returning gateway, secret_key_hint`,
          [
            organisationId,
            body.gateway,
            encryptSecret(body.secretKey, organisationId),
            encryptSecret(webhookSecret, organisationId),
            maskSecret(body.secretKey),
            body.active,
            auth.id,
          ],
        );

        const row = rows[0];
        if (!row) throw unprocessable("The gateway connection could not be saved.");
        return { gateway: row.gateway, secretKeyHint: row.secret_key_hint };
      });
    },
  );

  // -------------------------------------------------------------- collection

  /**
   * Start a collection and hand back somewhere to send the payer.
   *
   * A tenant may do this for their own tenancy; staff with `payment.record` may
   * do it on their behalf. RLS decides which tenancies are reachable either
   * way, so this route does not re-derive that rule.
   */
  app.post(
    "/organisations/:organisationId/payments/collect",
    {
      schema: {
        params,
        body: collectBody,
        response: {
          201: z.object({
            reference: z.string(),
            redirectUrl: z.string(),
            gateway: z.string(),
          }),
        },
      },
    },
    async (request, reply) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const body = request.body;

      const gatewayKey = gatewayForCurrency(body.currency);
      if (!gatewayKey) {
        throw unprocessable(`No payment gateway settles ${body.currency}.`);
      }

      if (!env.PAYMENT_RETURN_URL) {
        throw unprocessable(
          "PAYMENT_RETURN_URL is not configured, so a payer could not be returned " +
            "to the application after paying.",
        );
      }

      // Everything that needs the caller's identity happens here; the call out
      // to the provider happens after, deliberately outside the transaction.
      const prepared = await withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);

        const { rows } = await client.query<{
          party_id: string;
          party_email: string | null;
        }>(
          `select t.party_id, p.email::text as party_email
             from public.tenancies t
             join public.parties p on p.id = t.party_id
            where t.id = $1 and t.organisation_id = $2`,
          [body.tenancyId, organisationId],
        );

        const tenancy = rows[0];
        // RLS already narrowed this. Absent means unreachable, not forbidden.
        if (!tenancy) throw notFound("Tenancy");

        const isOwnTenancy = await client.query<{ ok: boolean }>(
          `select exists (
             select 1 from public.parties p
              where p.id = $1 and p.user_id = $2
           ) as ok`,
          [tenancy.party_id, auth.id],
        );

        // Staff collecting on someone's behalf need the permission; a tenant
        // paying their own rent does not.
        if (!isOwnTenancy.rows[0]?.ok) {
          requirePermission(context, "payment.record");
        }

        if (!tenancy.party_email) {
          throw unprocessable(
            "This tenant has no email address on file, and both providers require one.",
          );
        }

        const reference = `rr_${randomUUID().replace(/-/g, "")}`;
        const amountMinor = toMinorUnits(body.amount);

        await client.query(
          `insert into public.payment_intents
             (organisation_id, tenancy_id, party_id, gateway, reference,
              amount_minor, currency, created_by)
           values ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            organisationId,
            body.tenancyId,
            tenancy.party_id,
            gatewayKey,
            reference,
            amountMinor,
            body.currency,
            auth.id,
          ],
        );

        return { reference, amountMinor, payerEmail: tenancy.party_email };
      });

      // OUTSIDE the transaction on purpose. A provider that takes four seconds
      // to answer would otherwise hold a database connection — and one of ten
      // — for the whole of it.
      /**
       * The agency's own key, read with elevated privileges and nothing else.
       *
       * RLS on organisation_payment_gateways requires `org.settings` — rightly,
       * since those rows hold credentials and a tenant must never select them.
       * But a tenant paying their own rent is the main caller of this route, so
       * reading the key as them returns nothing and the collection is refused
       * with "no account connected" while one plainly is.
       *
       * AFTER the transaction above, never before. Checking the gateway first
       * tells someone who is not entitled to this tenancy whether the agency
       * takes card payments, and answers them with the wrong error — they
       * should be told the tenancy does not exist, which is what the
       * authorising transaction already decided.
       */
      const connection = await withElevated(
        contextFrom(request, organisationId),
        async (client) => {
          const { rows } = await client.query<{
            secret_key_encrypted: string;
            active: boolean;
          }>(
            `select secret_key_encrypted, active
               from public.organisation_payment_gateways
              where organisation_id = $1 and gateway = $2`,
            [organisationId, gatewayKey],
          );
          return rows[0] ?? null;
        },
        "A tenant paying their own rent cannot read the agency's gateway credentials, and correctly so; the key is read here and used only to reach the provider.",
      );

      if (!connection || !connection.active) {
        await failIntent(
          request,
          organisationId,
          prepared.reference,
          `No active ${gatewayKey} connection.`,
        );
        throw unprocessable(
          `This organisation has not connected a ${gatewayKey} account, so ` +
            `${body.currency} cannot be collected online.`,
        );
      }

      let started;
      try {
        started = await gateway(gatewayKey).start(
          {
            amountMinor: prepared.amountMinor,
            currency: body.currency,
            returnUrl: env.PAYMENT_RETURN_URL,
            payerEmail: prepared.payerEmail,
            reference: prepared.reference,
          },
          {
            secretKey: decryptSecret(connection.secret_key_encrypted, organisationId),
            webhookSecret: "",
          },
        );
      } catch (error) {
        /**
         * A provider refusing the agency's key is NOT an internal error.
         *
         * Left as a 500 it pages someone, files a bug report, and tells the
         * tenant "something went wrong" — when the actual problem is a wrong
         * or revoked API key that an admin can fix in a minute. It is reported
         * as unprocessable, with the provider's own words, because those are
         * what make it fixable.
         */
        await failIntent(
          request,
          organisationId,
          prepared.reference,
          (error as Error).message,
        );

        throw unprocessable(
          `${gatewayKey} would not start this payment. ${(error as Error).message} ` +
            `Nothing has been charged.`,
        );
      }

      await withElevated(
        contextFrom(request, organisationId),
        (client) =>
          client.query(`update public.payment_intents set provider_reference = $2 where reference = $1`, [
            prepared.reference,
            started.providerReference,
          ]),
        "Recording the provider's own id against an intent the caller has already been authorised for.",
      );

      void reply.status(201);
      return {
        reference: prepared.reference,
        redirectUrl: started.redirectUrl,
        gateway: gatewayKey,
      };
    },
  );
}

/**
 * THE WEBHOOK RECEIVER, registered as its own plugin.
 *
 * Separate because it needs the RAW body. Signature schemes cover the exact
 * bytes the provider sent, and `JSON.stringify(JSON.parse(body))` is not those
 * bytes — key order and number formatting both move. Fastify's content type
 * parsers are encapsulated, so overriding the JSON parser inside this plugin
 * leaves every other route in the service parsing JSON normally.
 */
export async function paymentWebhookRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.addContentTypeParser(
    "application/json",
    { parseAs: "string" },
    (_request, body, done) => {
      done(null, { raw: typeof body === "string" ? body : body.toString("utf8") });
    },
  );

  fastify.post<{ Params: { gateway: string } }>(
    "/webhooks/payments/:gateway",
    async (request, reply) => {
      const key = request.params.gateway as GatewayKey;
      if (key !== "stripe" && key !== "paystack") {
        return reply.status(404).send({ received: false });
      }

      const raw = (request.body as { raw?: string })?.raw ?? "";
      const reference = peekReference(raw, key);

      // Nothing to match. Answer 200 so the provider stops retrying an event
      // that will never apply to us — a 4xx here means an indefinite retry
      // loop for an event that is not ours.
      if (!reference) return reply.status(200).send({ received: true, applied: false });

      const outcome = await withElevated(
        contextFrom(request, null),
        async (client) => {
          const { rows } = await client.query<{
            id: string;
            organisation_id: string;
            tenancy_id: string;
            party_id: string;
            amount_minor: string;
            currency: string;
            state: string;
            webhook_secret_encrypted: string | null;
          }>(
            `select pi.id, pi.organisation_id, pi.tenancy_id, pi.party_id,
                    pi.amount_minor::text as amount_minor, pi.currency, pi.state,
                    g.webhook_secret_encrypted
               from public.payment_intents pi
               left join public.organisation_payment_gateways g
                      on g.organisation_id = pi.organisation_id and g.gateway = pi.gateway
              where pi.reference = $1
              for update of pi`,
            [reference],
          );

          const intent = rows[0];
          if (!intent || !intent.webhook_secret_encrypted) return { applied: false } as const;

          // NOTHING ABOVE THIS LINE HAS BEEN BELIEVED. The body was parsed
          // only to find which row to lock and whose secret to check against.
          const secret = decryptSecret(intent.webhook_secret_encrypted, intent.organisation_id);
          const event = gateway(key).verifyWebhook(raw, request.headers, {
            secretKey: "",
            webhookSecret: secret,
          });

          if (!event) return { applied: false, unsigned: true } as const;

          // Already terminal. A provider retries until it gets a 200 and an
          // attacker replays deliberately; both land here and do nothing.
          if (intent.state !== "created") return { applied: false, duplicate: true } as const;

          if (!event.succeeded) {
            await client.query(
              `update public.payment_intents
                  set state = 'failed', last_error = $2
                where id = $1`,
              [intent.id, event.detail ?? "The provider reported a failure."],
            );
            return { applied: true, succeeded: false } as const;
          }

          // The provider's figure is authoritative for what was actually
          // taken. Recording our own requested amount instead would silently
          // paper over a partial payment.
          if (String(event.amountMinor) !== intent.amount_minor) {
            await client.query(
              `update public.payment_intents
                  set state = 'failed', last_error = $2
                where id = $1`,
              [
                intent.id,
                `Provider settled ${event.amountMinor} against an intent for ${intent.amount_minor}.`,
              ],
            );
            return { applied: true, succeeded: false, mismatch: true } as const;
          }

          const payment = await client.query<{ id: string }>(
            `insert into public.payments
               (organisation_id, tenancy_id, party_id, amount, currency, received_on,
                method, reference, note, payment_intent_id)
             values ($1, $2, $3, $4::numeric, $5, current_date, $6, $7, $8, $9)
             returning id`,
            [
              intent.organisation_id,
              intent.tenancy_id,
              intent.party_id,
              fromMinorUnits(event.amountMinor),
              intent.currency,
              key === "paystack" ? "transfer" : "ach",
              event.providerReference,
              `Collected online via ${key}.`,
              intent.id,
            ],
          );

          const paymentId = payment.rows[0]?.id;

          await client.query(
            `update public.payment_intents
                set state = 'succeeded', payment_id = $2, settled_at = now(),
                    provider_reference = coalesce(provider_reference, $3)
              where id = $1`,
            [intent.id, paymentId, event.providerReference],
          );

          return { applied: true, succeeded: true } as const;
        },
        "A payment webhook is unauthenticated by nature; the signature over the raw body is the authorisation, and it is verified before anything is written.",
      );

      // An unsigned event is the one case worth refusing loudly: it is either
      // a misconfigured secret or someone probing.
      if ("unsigned" in outcome && outcome.unsigned) {
        return reply.status(400).send({ received: false });
      }

      return reply.status(200).send({ received: true, applied: outcome.applied });
    },
  );
}
