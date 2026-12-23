import type { ServerProviderBilling, ServerProviderUsageLimits } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest } from "effect/http";

import {
  BILLING_TTL_MS,
  chatGptSubscriptionToBilling,
  chatGptSubscriptionUrl,
  decodeChatGptSubscription,
} from "../usage/subscriptionBilling.ts";

const CodexAuth = Schema.Struct({
  tokens: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        access_token: Schema.String,
        account_id: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
});
const decodeCodexAuth = Schema.decodeUnknownEffect(Schema.fromJsonString(CodexAuth));

/**
 * Reads when a ChatGPT login next bills, from the token Codex keeps in `auth.json`.
 * The app-server has no request for it, and the date changes monthly, so reads are cached.
 */
export const makeCodexBillingReader = Effect.fn("makeCodexBillingReader")(function* (
  codexHome: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
  let cached:
    | {
        readonly accountId: string;
        readonly readAt: number;
        readonly billing: ServerProviderBilling | undefined;
      }
    | undefined;

  const read = Effect.gen(function* () {
    const auth = yield* fileSystem
      .readFileString(path.join(codexHome, "auth.json"))
      .pipe(Effect.flatMap(decodeCodexAuth));
    const accountId = auth.tokens?.account_id?.trim();
    const token = auth.tokens?.access_token;
    if (!accountId || !token) return undefined;
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    if (cached?.accountId === accountId && now - cached.readAt < BILLING_TTL_MS) {
      return cached.billing;
    }
    const fresh = yield* client
      .execute(
        HttpClientRequest.get(chatGptSubscriptionUrl(accountId)).pipe(
          HttpClientRequest.bearerToken(token),
          HttpClientRequest.setHeader("Chatgpt-Account-Id", accountId),
        ),
      )
      .pipe(
        Effect.flatMap((response) => response.text),
        Effect.flatMap(decodeChatGptSubscription),
        Effect.map(chatGptSubscriptionToBilling),
        Effect.timeoutOption("5 seconds"),
        Effect.orElseSucceed(() => Option.none()),
      );
    if (Option.isNone(fresh)) {
      return cached?.accountId === accountId ? cached.billing : undefined;
    }
    cached = { accountId, readAt: now, billing: fresh.value };
    return fresh.value;
  }).pipe(Effect.orElseSucceed(() => undefined));

  /** Adds the billing date to readable limits; unavailable limits stay as they are. */
  return (limits: ServerProviderUsageLimits | undefined) =>
    limits === undefined || limits.unavailable
      ? Effect.succeed(limits)
      : read.pipe(Effect.map((billing) => (billing ? { ...limits, billing } : limits)));
});
