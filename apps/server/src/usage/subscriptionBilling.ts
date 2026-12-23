import type { ServerProviderBilling } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** Billing dates move once a month, so a read can stand for hours. */
export const BILLING_TTL_MS = 6 * 60 * 60 * 1000;

export const CLAUDE_PROFILE_URL = "https://api.anthropic.com/api/oauth/profile";
export const chatGptSubscriptionUrl = (accountId: string) =>
  `https://chatgpt.com/backend-api/subscriptions?account_id=${encodeURIComponent(accountId)}`;

const ClaudeProfile = Schema.Struct({
  organization: Schema.Struct({
    billing_type: Schema.optional(Schema.NullOr(Schema.String)),
    subscription_status: Schema.optional(Schema.NullOr(Schema.String)),
    subscription_created_at: Schema.optional(Schema.NullOr(Schema.String)),
    payment_auth_hosted_invoice_url: Schema.optional(Schema.NullOr(Schema.String)),
  }),
});

const ChatGptSubscription = Schema.Struct({
  is_active: Schema.optional(Schema.NullOr(Schema.Boolean)),
  will_renew: Schema.optional(Schema.NullOr(Schema.Boolean)),
  active_until: Schema.optional(Schema.NullOr(Schema.String)),
  is_delinquent: Schema.optional(Schema.NullOr(Schema.Boolean)),
  entitlement: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        has_active_subscription: Schema.optional(Schema.NullOr(Schema.Boolean)),
        is_active_subscription_gratis: Schema.optional(Schema.NullOr(Schema.Boolean)),
        renews_at: Schema.optional(Schema.NullOr(Schema.String)),
        cancels_at: Schema.optional(Schema.NullOr(Schema.String)),
        expires_at: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
});

export const decodeClaudeProfile = Schema.decodeUnknownEffect(Schema.fromJsonString(ClaudeProfile));
export const decodeChatGptSubscription = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ChatGptSubscription),
);

const isoOrUndefined = (value: string | null | undefined) => {
  const parsed = value ? DateTime.make(value) : Option.none();
  return Option.isSome(parsed) ? DateTime.formatIso(parsed.value) : undefined;
};

const daysInMonth = (year: number, month: number) =>
  month === 2
    ? year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
      ? 29
      : 28
    : [4, 6, 9, 11].includes(month)
      ? 30
      : 31;

/** The first monthly anniversary of `start` after `now`, clamping to short months like Stripe. */
function nextMonthlyAnniversary(start: string, now: number): string | undefined {
  const anchor = DateTime.make(start);
  if (Option.isNone(anchor)) return undefined;
  const parts = DateTime.toPartsUtc(anchor.value);
  let { year, month } = parts;
  // Bounded: a subscription older than a century is not a billing date worth showing.
  for (let step = 0; step < 1200; step += 1) {
    const candidate = Date.UTC(
      year,
      month - 1,
      Math.min(parts.day, daysInMonth(year, month)),
      parts.hour,
      parts.minute,
      parts.second,
    );
    if (candidate > now) return DateTime.formatIso(DateTime.makeUnsafe(candidate));
    month += 1;
    if (month === 13) {
      month = 1;
      year += 1;
    }
  }
  return undefined;
}

/** Claude reports only when the subscription started, so the date assumes monthly billing. */
export function claudeProfileToBilling(
  profile: typeof ClaudeProfile.Type,
  now: number,
): ServerProviderBilling | undefined {
  const organization = profile.organization;
  const status = organization.subscription_status;
  if (!organization.billing_type || organization.billing_type === "none") return undefined;
  if (status !== "active" && status !== "past_due" && status !== "trialing") return undefined;
  const renewsAt = organization.subscription_created_at
    ? nextMonthlyAnniversary(organization.subscription_created_at, now)
    : undefined;
  const pastDue = status === "past_due" || Boolean(organization.payment_auth_hosted_invoice_url);
  return {
    ...(renewsAt ? { renewsAt, estimated: true } : {}),
    willRenew: true,
    ...(pastDue ? { pastDue } : {}),
  };
}

export function chatGptSubscriptionToBilling(
  subscription: typeof ChatGptSubscription.Type,
): ServerProviderBilling | undefined {
  const entitlement = subscription.entitlement;
  const active = entitlement?.has_active_subscription ?? subscription.is_active ?? false;
  if (!active || entitlement?.is_active_subscription_gratis) return undefined;
  const willRenew = subscription.will_renew !== false && !entitlement?.cancels_at;
  const renewsAt = willRenew
    ? isoOrUndefined(entitlement?.renews_at ?? subscription.active_until)
    : isoOrUndefined(
        entitlement?.cancels_at ?? subscription.active_until ?? entitlement?.expires_at,
      );
  return {
    ...(renewsAt ? { renewsAt } : {}),
    willRenew,
    ...(subscription.is_delinquent ? { pastDue: true } : {}),
  };
}
