// The page "Propozycje tagów": the pending proposals of new tags, then each
// existing tag with pending suggestions. This part reads the data; the view
// itself is in src/components/tags/.
//
// Render it inside a <Suspense> boundary: it reads the session and the
// database at request time.

import { DatabaseNotConfigured } from "@/components/database-not-configured";
import { TagProposalList } from "@/components/tags/tag-proposals";
import { verifySession } from "@/lib/auth/dal";
import { getDb } from "@/lib/db/client";
import { listTagProposals, listTagSuggestionGroups } from "@/lib/tag-suggestions/queries";

/** `headingId` is the heading of the page, which takes the focus after the last card. */
export async function Proposals({ headingId }: { headingId: string }) {
  await verifySession();

  const result = getDb();
  if (!result.ok) {
    return <DatabaseNotConfigured />;
  }
  const [proposals, groups] = await Promise.all([
    listTagProposals(result.db),
    listTagSuggestionGroups(result.db),
  ]);
  return <TagProposalList proposals={proposals} groups={groups} returnFocusTo={headingId} />;
}
