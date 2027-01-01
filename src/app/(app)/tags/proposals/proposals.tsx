// The page "Propozycje tagów": the search of the model in a chosen period,
// the pending proposals of new tags, then each existing tag with pending
// suggestions. This part reads the data, the model setting and the jobs that
// ask the model about tags; the views are in src/components/tags/.
//
// Render it inside a <Suspense> boundary: it reads the session and the
// database at request time.

import { DatabaseNotConfigured } from "@/components/database-not-configured";
import { TagProposalList } from "@/components/tags/tag-proposals";
import { TagSearchForm } from "@/components/tags/tag-search-form";
import { verifySession } from "@/lib/auth/dal";
import { getDb } from "@/lib/db/client";
import { readModelConfig } from "@/lib/model/config";
import { recentTagPeriod } from "@/lib/tag-suggestions/model-pass";
import { listTagProposals, listTagSuggestionGroups } from "@/lib/tag-suggestions/queries";
import { tagJobStates } from "@/lib/tag-suggestions/search-state";

/** `headingId` is the heading of the page, which takes the focus after the last card. */
export async function Proposals({ headingId }: { headingId: string }) {
  await verifySession();

  const result = getDb();
  if (!result.ok) {
    return <DatabaseNotConfigured />;
  }
  const now = new Date();
  // Before the cards: a job that ends in between is then followed for one more
  // poll, which shows what it left, and never taken for one that is over.
  const jobs = tagJobStates(now.getTime());
  const [proposals, groups] = await Promise.all([
    listTagProposals(result.db),
    listTagSuggestionGroups(result.db),
  ]);
  return (
    <div className="flex flex-col gap-6">
      <TagSearchForm
        modelOn={readModelConfig().ok}
        jobs={jobs}
        defaultPeriod={recentTagPeriod(now)}
      />
      <TagProposalList proposals={proposals} groups={groups} returnFocusTo={headingId} />
    </div>
  );
}
