// The tab "Rozkład" of the page "Tagi": how the money spent with each tag is
// spread over the categories, in one currency and a range of dates. This part
// reads the data; the form and the view are in src/components/tags/.
//
// Render it inside a <Suspense> boundary: it reads the session and the
// database at request time.

import { DatabaseNotConfigured } from "@/components/database-not-configured";
import { NoAccounts } from "@/components/no-accounts";
import { TagSpreadView } from "@/components/tags/tag-spread";
import { TagSpreadForm } from "@/components/tags/tag-spread-form";
import { verifySession } from "@/lib/auth/dal";
import { getDb } from "@/lib/db/client";
import { listReportingCurrencies } from "@/lib/reporting/month-totals";
import { buildTagSpread } from "@/lib/tags/spread";
import { chooseSpreadCurrency, tagSpreadHref } from "@/lib/tags/spread-params";
import { readTagSpread, type TagSpreadSelection } from "@/lib/tags/spread-queries";

export async function TagSpreadSection({
  requested,
}: {
  /** What the address asks for; without a currency an account has, the default one. */
  requested: Partial<TagSpreadSelection>;
}) {
  await verifySession();

  const result = getDb();
  if (!result.ok) {
    return <DatabaseNotConfigured />;
  }
  const { db } = result;

  const currencies = await listReportingCurrencies(db);
  if (currencies.length === 0) {
    return <NoAccounts />;
  }
  const selection: TagSpreadSelection = {
    currency: chooseSpreadCurrency(currencies, requested.currency),
    from: requested.from,
    to: requested.to,
  };
  const spread = buildTagSpread(await readTagSpread(db, selection), selection);
  return (
    <div className="flex flex-col gap-6">
      <TagSpreadForm selection={selection} currencies={currencies} />
      {/* Keyed by the selection, so another one starts without a zoom. */}
      <TagSpreadView key={tagSpreadHref(selection)} spread={spread} selection={selection} />
    </div>
  );
}
