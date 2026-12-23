import { Suspense } from "react";

import { PageHeader } from "@/components/app-shell/page-header";
import { DatabaseNotConfigured } from "@/components/database-not-configured";
import {
  NoTags,
  TagList,
  TagListSkeleton,
  TagProposalsLink,
} from "@/components/tags/tag-list";
import { Skeleton } from "@/components/ui/skeleton";
import { tagPageTexts, tagTexts } from "@/i18n/pl";
import { verifySession } from "@/lib/auth/dal";
import { getDb } from "@/lib/db/client";
import { countTagProposals } from "@/lib/tag-suggestions/queries";
import { listTags } from "@/lib/tags/queries";

export default function TagsPage() {
  return (
    <>
      <PageHeader
        title={tagTexts.cardTitle}
        titleTerm="tag"
        description={tagPageTexts.description}
      />
      {/* The session and the data are read at request time, inside this boundary. */}
      <Suspense
        fallback={
          <div className="flex flex-col gap-4">
            <Skeleton className="h-11 w-44 md:h-10" />
            <TagListSkeleton />
          </div>
        }
      >
        <Tags />
      </Suspense>
    </>
  );
}

async function Tags() {
  await verifySession();

  const result = getDb();
  if (!result.ok) {
    return <DatabaseNotConfigured />;
  }

  const [tags, proposals] = await Promise.all([
    listTags(result.db),
    countTagProposals(result.db),
  ]);
  // The first proposal comes before the first tag, so the link is always there.
  return (
    <div className="flex flex-col gap-4">
      <TagProposalsLink count={proposals} />
      {tags.length === 0 ? <NoTags /> : <TagList tags={tags} />}
    </div>
  );
}
