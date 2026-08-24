/**
 * NOTIFICATION DELIVERY — provider adapters.
 *
 * Email and WhatsApp for Nigeria, email and SMS for the USA. Which channels an
 * organisation actually uses is a row (`notification_templates.enabled`), not a
 * branch here; this module only knows how to hand a rendered message to a
 * transport.
 *
 * A PROVIDER IS AN ADAPTER. Swapping the mock for Resend, Postmark, Twilio or
 * the WhatsApp Business API is a new implementation of `NotificationProvider`
 * and an environment variable — no call site moves, and the outbox, the
 * idempotency key, the retry counter and the audit trail are all unchanged.
 *
 * The mock does not pretend to send. It records what WOULD have gone out, which
 * is what makes the reminder ladder testable end to end: you can run the worker,
 * inspect `notifications`, and see that a Lagos tenant on annual rent got 90/60/
 * 30/7 and a Houston tenant on monthly rent got 14/3 — without anyone's phone
 * buzzing.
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
}

export interface NotificationProvider {
  readonly name: string;
  readonly channels: readonly Channel[];
  send(message: OutboundMessage): Promise<DeliveryResult>;
}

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
      return { delivered: false, providerReference: null, error: "No destination on file." };
    }

    // A destination that could not possibly work fails, rather than silently
    // "succeeding" and hiding a data problem until someone asks why a tenant
    // never got their reminder.
    const looksValid =
      message.channel === "email"
        ? /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(message.destination)
        : /^\+?\d[\d\s-]{6,}$/.test(message.destination);

    if (!looksValid) {
      return {
        delivered: false,
        providerReference: null,
        error: `${message.destination} is not a usable ${message.channel} destination.`,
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
      };
    }

    return {
      delivered: true,
      providerReference: `MOCK-${hash.toString(16).toUpperCase()}-${message.channel}`,
    };
  }
}

/**
 * The provider in use.
 *
 * A real integration replaces this one function. Everything above and around it
 * — the ladder, the idempotency constraint, the retry counter, the per-record
 * log — is provider-independent.
 */
export function notificationProvider(): NotificationProvider {
  return new MockNotificationProvider();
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
