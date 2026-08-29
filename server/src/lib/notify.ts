import nodemailer, { type Transporter } from "nodemailer";
import { env } from "../env.js";

/**
 * NOTIFICATION DELIVERY — provider adapters.
 *
 * Email and WhatsApp for Nigeria, email and SMS for the USA. Which channels an
 * organisation actually uses is a row (`notification_templates.enabled`), not a
 * branch here; this module only knows how to hand a rendered message to a
 * transport.
 *
 * A PROVIDER IS AN ADAPTER. There are three real ones below — Resend for email,
 * Twilio for SMS and WhatsApp, and a no-op for in-app — plus the mock. Which
 * combination is in use is decided by configuration at boot, not by a branch at
 * the call site, and `drainNotifications` is unchanged whichever it is.
 *
 * PRODUCTION REFUSES TO MOCK. A worker that reports "sent" while nothing left
 * the building is worse than one that fails: the queue drains, the record says
 * the tenant was told, and nobody discovers otherwise until someone is pursued
 * over a reminder they never received. `env.ts` therefore rejects a production
 * boot with no email transport configured, and the composite below refuses a
 * channel it has no adapter for rather than quietly succeeding.
 */

export type Channel = "email" | "sms" | "whatsapp" | "in_app";

export interface OutboundMessage {
  channel: Channel;
  /** Email address or E.164 phone number. */
  destination: string;
  subject: string | null;
  body: string;
  /** For the provider's own idempotency, where it supports one. */
  reference: string;
}

export interface DeliveryResult {
  delivered: boolean;
  /** The provider's id for the message, kept for dispute resolution. */
  providerReference: string | null;
  error?: string;
  /**
   * True when retrying cannot help: a malformed address, a number that is not
   * a mobile, a recipient who has opted out.
   *
   * The caller used to infer this by matching the mock's error WORDING, which
   * meant every real provider's failures looked transient and were retried
   * five times — including the ones that are permanent by definition, like an
   * invalid number. An adapter knows which of its own failures are final, so
   * it says so here rather than leaving it to a regular expression.
   */
  permanent?: boolean;
}

export interface NotificationProvider {
  readonly name: string;
  readonly channels: readonly Channel[];
  send(message: OutboundMessage): Promise<DeliveryResult>;
}

/** Every outbound call is bounded. A hung provider must not hold the worker. */
const REQUEST_TIMEOUT_MS = 15_000;

// --------------------------------------------------------------------- email

/**
 * Resend.
 *
 * Chosen over SMTP because a queue worker wants a request/response with an id
 * it can store, not a connection it has to keep alive. That id goes into
 * `notifications.provider_reference`, so a tenant disputing "I was never told"
 * can be answered from the record.
 */
export class ResendEmailProvider implements NotificationProvider {
  readonly name = "resend";
  readonly channels = ["email"] as const;

  constructor(
    private readonly apiKey: string,
    private readonly from: string,
  ) {}

  async send(message: OutboundMessage): Promise<DeliveryResult> {
    if (!isEmail(message.destination)) {
      return {
        delivered: false,
        providerReference: null,
        error: `${message.destination} is not a usable email address.`,
        permanent: true,
      };
    }

    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          "content-type": "application/json",
          // Resend deduplicates on this, so a retry after an ambiguous
          // timeout cannot send the same reminder twice.
          "Idempotency-Key": message.reference,
        },
        body: JSON.stringify({
          from: this.from,
          to: [message.destination],
          subject: message.subject ?? "",
          text: message.body,
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        id?: string;
        message?: string;
        name?: string;
      };

      if (!response.ok) {
        return {
          delivered: false,
          providerReference: null,
          error: `Resend ${response.status}: ${payload.message ?? payload.name ?? "unknown error"}`,
          // 4xx other than 429 is our fault and will not fix itself.
          permanent: response.status >= 400 && response.status < 500 && response.status !== 429,
        };
      }

      return { delivered: true, providerReference: payload.id ?? null };
    } catch (error) {
      return {
        delivered: false,
        providerReference: null,
        error: `Resend unreachable: ${(error as Error).message}`,
        permanent: false,
      };
    }
  }
}

/**
 * SMTP — Gmail, Google Workspace, or any other relay.
 *
 * WHAT YOU GIVE UP BY CHOOSING THIS, recorded here because it is invisible at
 * the call site and matters most on the day someone disputes a notice:
 *
 *   - NO DELIVERY EVIDENCE. An HTTP provider returns an id and, later, delivery
 *     and bounce events. SMTP returns `250 OK` from the first relay and
 *     nothing more. What lands in `provider_reference` is the Message-ID this
 *     process generated — proof that we SENT, never that they RECEIVED. For a
 *     rent reminder that precedes a legal step, those are different claims.
 *
 *   - A DAILY CEILING. Gmail allows roughly 500 recipients a day on a personal
 *     account and 2,000 on Workspace. The reminder ladder is spiky by design —
 *     90/60/30/7 for annual rent lands in clusters — so the limit is reached
 *     at month end or not at all. Exceeding it returns 550 and this adapter
 *     marks it permanent, which retires the reminder rather than retrying it.
 *     That is the correct handling of a quota and the wrong outcome for a
 *     tenant, and it is the clearest signal that the volume has outgrown SMTP.
 *
 *   - DELIVERABILITY. Mail sent through Gmail as an agency's own domain fails
 *     SPF and DKIM unless that domain is verified in Google Workspace. The
 *     message is not rejected; it is filed as spam, which is worse because
 *     nothing here can detect it.
 *
 * The connection is POOLED and rate-limited. A drain pass sends a burst, and
 * opening a TLS connection per message is both slow and a reliable way to be
 * treated as an attacker by the relay.
 */
export class SmtpEmailProvider implements NotificationProvider {
  readonly name = "smtp";
  readonly channels = ["email"] as const;

  private transporter: Transporter | null = null;

  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly user: string,
    private readonly password: string,
    private readonly from: string,
  ) {}

  /** Built on first use so that constructing the provider opens no sockets. */
  private transport(): Transporter {
    if (!this.transporter) {
      this.transporter = nodemailer.createTransport({
        host: this.host,
        port: this.port,
        // 465 is implicit TLS; 587 upgrades with STARTTLS. Anything else is a
        // deliberate choice by whoever set the port.
        secure: this.port === 465,
        auth: { user: this.user, pass: this.password },
        pool: true,
        maxConnections: 3,
        maxMessages: 100,
        // Gmail throttles aggressively on burst. Fourteen a second is well
        // inside its tolerance and still drains a queue quickly.
        rateLimit: 14,
        connectionTimeout: REQUEST_TIMEOUT_MS,
        greetingTimeout: REQUEST_TIMEOUT_MS,
        socketTimeout: REQUEST_TIMEOUT_MS,
      });
    }
    return this.transporter;
  }

  async send(message: OutboundMessage): Promise<DeliveryResult> {
    if (!isEmail(message.destination)) {
      return {
        delivered: false,
        providerReference: null,
        error: `${message.destination} is not a usable email address.`,
        permanent: true,
      };
    }

    try {
      const info = await this.transport().sendMail({
        from: this.from,
        to: message.destination,
        subject: message.subject ?? "",
        text: message.body,
        // Carried so a reply or a bounce can be tied back to the queue row.
        headers: { "X-Rentroll-Reference": message.reference },
      });

      return { delivered: true, providerReference: info.messageId ?? null };
    } catch (error) {
      // SMTP says what it means in the reply code: 5xx is a refusal that will
      // be repeated, 4xx is "not now". Anything without a code is a socket
      // problem, which is transient by nature.
      const code = (error as { responseCode?: number }).responseCode;
      return {
        delivered: false,
        providerReference: null,
        error: `SMTP ${code ?? "error"}: ${(error as Error).message}`,
        permanent: typeof code === "number" && code >= 500 && code < 600,
      };
    }
  }

  /** Closes the pool. The cron exits after one pass and should not linger. */
  async close(): Promise<void> {
    this.transporter?.close();
    this.transporter = null;
  }
}

// ------------------------------------------------------------ sms / whatsapp

/**
 * Twilio, for both SMS and WhatsApp.
 *
 * ONE ADAPTER FOR TWO CHANNELS because it is one API: the only difference is
 * the `whatsapp:` prefix on both ends of the conversation.
 *
 * A CONSTRAINT THAT IS NOT A CODE PROBLEM. A rent reminder is business-
 * initiated, and WhatsApp only permits business-initiated messages from a
 * template Meta has approved in advance — outside a 24-hour window opened by
 * the tenant's own reply, free-form text is refused. Approval is a business
 * process measured in days, so it cannot be done from here. Supply the approved
 * template's Content SID as TWILIO_WHATSAPP_CONTENT_SID and the rendered text
 * is sent as that template's variable; without it, WhatsApp works in the
 * sandbox and inside an open session window and is refused by Meta otherwise.
 * SMS carries no such restriction.
 */
export class TwilioProvider implements NotificationProvider {
  readonly name = "twilio";
  readonly channels = ["sms", "whatsapp"] as const;

  constructor(
    private readonly accountSid: string,
    private readonly authToken: string,
    private readonly smsFrom: string | null,
    private readonly whatsappFrom: string | null,
    private readonly whatsappContentSid: string | null,
  ) {}

  /**
   * Twilio's own codes for "this will never work". Retrying any of these burns
   * four more attempts to reach the same conclusion.
   *
   * 21211 invalid To; 21214 To not reachable; 21408 region not enabled;
   * 21610 recipient unsubscribed; 21614 not a mobile number;
   * 63003 WhatsApp recipient not found; 63016 free-form outside the window.
   */
  private static readonly PERMANENT_CODES = new Set([
    21211, 21214, 21408, 21610, 21614, 63003, 63016,
  ]);

  async send(message: OutboundMessage): Promise<DeliveryResult> {
    const isWhatsApp = message.channel === "whatsapp";
    const from = isWhatsApp ? this.whatsappFrom : this.smsFrom;

    if (!from) {
      return {
        delivered: false,
        providerReference: null,
        error: `No Twilio sender is configured for ${message.channel}.`,
        permanent: true,
      };
    }

    if (!isPhone(message.destination)) {
      return {
        delivered: false,
        providerReference: null,
        error: `${message.destination} is not a usable ${message.channel} destination.`,
        permanent: true,
      };
    }

    const prefix = isWhatsApp ? "whatsapp:" : "";
    const form = new URLSearchParams({
      To: `${prefix}${normalisePhone(message.destination)}`,
      From: `${prefix}${from}`,
    });

    // An approved template is addressed by SID, with the rendered text as its
    // single variable. Meta approves the SHAPE; the figures inside it are still
    // ours, and still come from the ledger.
    if (isWhatsApp && this.whatsappContentSid) {
      form.set("ContentSid", this.whatsappContentSid);
      form.set("ContentVariables", JSON.stringify({ "1": message.body }));
    } else {
      form.set("Body", message.body);
    }

    const credentials = Buffer.from(`${this.accountSid}:${this.authToken}`).toString("base64");

    try {
      const response = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${this.accountSid}/Messages.json`,
        {
          method: "POST",
          headers: {
            authorization: `Basic ${credentials}`,
            "content-type": "application/x-www-form-urlencoded",
          },
          body: form,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        },
      );

      const payload = (await response.json().catch(() => ({}))) as {
        sid?: string;
        code?: number;
        message?: string;
      };

      if (!response.ok) {
        const code = typeof payload.code === "number" ? payload.code : null;
        return {
          delivered: false,
          providerReference: null,
          error: `Twilio ${response.status}${code === null ? "" : ` (${code})`}: ${payload.message ?? "unknown error"}`,
          permanent: code !== null && TwilioProvider.PERMANENT_CODES.has(code),
        };
      }

      return { delivered: true, providerReference: payload.sid ?? null };
    } catch (error) {
      return {
        delivered: false,
        providerReference: null,
        error: `Twilio unreachable: ${(error as Error).message}`,
        permanent: false,
      };
    }
  }
}

// -------------------------------------------------------------------- in-app

/**
 * In-app needs no transport: the row in `notifications` IS the delivery, and
 * the portal reads it. Saying so explicitly keeps `in_app` from falling through
 * to the composite's "no adapter" refusal.
 */
export class InAppProvider implements NotificationProvider {
  readonly name = "in-app";
  readonly channels = ["in_app"] as const;

  async send(message: OutboundMessage): Promise<DeliveryResult> {
    return { delivered: true, providerReference: `IN-APP-${message.reference}` };
  }
}

// ----------------------------------------------------------------- composite

/**
 * Routes each message to the adapter that owns its channel.
 *
 * A channel with no adapter is a FAILURE, not a silent success. If an
 * organisation has WhatsApp templates enabled and no WhatsApp credentials, the
 * right outcome is a queue full of visible errors, not a queue that drains into
 * nothing.
 */
export class CompositeNotificationProvider implements NotificationProvider {
  readonly name: string;
  readonly channels: readonly Channel[];
  private readonly byChannel = new Map<Channel, NotificationProvider>();

  constructor(providers: readonly NotificationProvider[]) {
    for (const provider of providers) {
      for (const channel of provider.channels) {
        // First registered wins, so the order in notificationProvider() is the
        // precedence order.
        if (!this.byChannel.has(channel)) this.byChannel.set(channel, provider);
      }
    }
    this.channels = [...this.byChannel.keys()];
    this.name = providers.map((provider) => provider.name).join("+") || "none";
  }

  async send(message: OutboundMessage): Promise<DeliveryResult> {
    const provider = this.byChannel.get(message.channel);
    if (!provider) {
      return {
        delivered: false,
        providerReference: null,
        error: `No provider is configured for the ${message.channel} channel.`,
        permanent: true,
      };
    }
    return provider.send(message);
  }
}

// ---------------------------------------------------------------------- mock

/**
 * The mock provider.
 *
 * Deterministic, and deliberately not silent about it: `providerReference` is
 * prefixed `MOCK-` so a delivered notification can never be mistaken for a real
 * one when reading the table months later.
 *
 * It fails a small, stable fraction of messages. A worker that has never seen a
 * delivery failure is a worker whose retry path has never run.
 */
export class MockNotificationProvider implements NotificationProvider {
  readonly name = "mock";
  readonly channels = ["email", "sms", "whatsapp", "in_app"] as const;

  async send(message: OutboundMessage): Promise<DeliveryResult> {
    if (!message.destination) {
      return {
        delivered: false,
        providerReference: null,
        error: "No destination on file.",
        permanent: true,
      };
    }

    // A destination that could not possibly work fails, rather than silently
    // "succeeding" and hiding a data problem until someone asks why a tenant
    // never got their reminder.
    const looksValid =
      message.channel === "email" ? isEmail(message.destination) : isPhone(message.destination);

    if (!looksValid) {
      return {
        delivered: false,
        providerReference: null,
        error: `${message.destination} is not a usable ${message.channel} destination.`,
        permanent: true,
      };
    }

    // Stable pseudo-failure on ~1 in 20, keyed off the reference so the same
    // message always behaves the same way across runs.
    const hash = [...message.reference].reduce((sum, char) => sum + char.charCodeAt(0), 0);
    if (hash % 20 === 0) {
      return {
        delivered: false,
        providerReference: null,
        error: "Provider temporarily unavailable.",
        permanent: false,
      };
    }

    return {
      delivered: true,
      providerReference: `MOCK-${hash.toString(16).toUpperCase()}-${message.channel}`,
    };
  }
}

// ----------------------------------------------------------------- selection

function isEmail(value: string): boolean {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value);
}

function isPhone(value: string): boolean {
  return /^\+?\d[\d\s-]{6,}$/.test(value);
}

/** Twilio wants E.164. Spaces and dashes are how humans type numbers. */
function normalisePhone(value: string): string {
  const compact = value.replace(/[\s-]/g, "");
  return compact.startsWith("+") ? compact : `+${compact}`;
}

/**
 * Builds the provider from configuration.
 *
 * Deliberately NOT memoised across calls: the worker constructs it once per run
 * and a long-lived cache would outlive a credential rotation.
 */
export function notificationProvider(): NotificationProvider {
  const adapters: NotificationProvider[] = [];

  // Resend first when both are configured: an HTTP provider gives a delivery
  // id and bounce events, which SMTP cannot. Configuring both is the migration
  // path off SMTP, and it needs no code change.
  if (env.RESEND_API_KEY && env.NOTIFICATION_EMAIL_FROM) {
    adapters.push(new ResendEmailProvider(env.RESEND_API_KEY, env.NOTIFICATION_EMAIL_FROM));
  } else if (env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASSWORD && env.NOTIFICATION_EMAIL_FROM) {
    adapters.push(
      new SmtpEmailProvider(
        env.SMTP_HOST,
        env.SMTP_PORT,
        env.SMTP_USER,
        env.SMTP_PASSWORD,
        env.NOTIFICATION_EMAIL_FROM,
      ),
    );
  }

  if (env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN) {
    adapters.push(
      new TwilioProvider(
        env.TWILIO_ACCOUNT_SID,
        env.TWILIO_AUTH_TOKEN,
        env.TWILIO_SMS_FROM ?? null,
        env.TWILIO_WHATSAPP_FROM ?? null,
        env.TWILIO_WHATSAPP_CONTENT_SID ?? null,
      ),
    );
  }

  adapters.push(new InAppProvider());

  // Only the in-app no-op registered: nothing can actually leave the building.
  // In development that is the intended default; in production env.ts has
  // already refused to boot, so this branch is unreachable there.
  if (adapters.length === 1) {
    return new MockNotificationProvider();
  }

  return new CompositeNotificationProvider(adapters);
}

/**
 * Fills `{{placeholders}}` in a template body.
 *
 * Deliberately dumb: an unknown placeholder is left visible as `{{name}}` rather
 * than silently blanked. A reminder that says "your rent of {{amount}} is due"
 * is obviously broken and gets fixed; one that says "your rent of  is due" looks
 * like a typo and ships.
 */
export function render(
  template: string,
  values: Record<string, string | null | undefined>,
): string {
  return template.replace(/\{\{(\w+)\}\}/g, (whole, key: string) => {
    const value = values[key];
    return value === null || value === undefined ? whole : value;
  });
}
