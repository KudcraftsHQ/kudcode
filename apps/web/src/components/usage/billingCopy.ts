import type { ServerProviderBilling } from "@t3tools/contracts";
import type { useGT } from "gt-react";

import { formatUpcomingDate } from "../../timestampFormat";

export interface BillingCopy {
  readonly label: string;
  readonly date: string | null;
  readonly when: string | null;
}

/** "Renews" · "~Mon, Jan 4" · "in 12 days", split so rows, lists and tooltips lay it out their own way. */
export function formatBillingCopy(
  billing: ServerProviderBilling | undefined,
  now: number,
  gt: ReturnType<typeof useGT>,
): BillingCopy | null {
  if (!billing) return null;
  const date = billing.renewsAt ? formatUpcomingDate(billing.renewsAt, now) : null;
  const label =
    billing.willRenew === false
      ? gt("Ends", { $context: "a subscription that will not renew ends on a date" })
      : gt("Renews", { $context: "when a subscription next charges" });
  const when = !date
    ? null
    : date.days <= 0
      ? gt("today")
      : date.days === 1
        ? gt("tomorrow")
        : gt("{days, plural, one {in # day} other {in # days}}", { days: date.days });
  return {
    label,
    date: date ? `${billing.estimated ? "~" : ""}${date.label}` : null,
    when,
  };
}
