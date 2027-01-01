import { type ReactNode, Suspense } from "react";

import { PageHeader } from "@/components/app-shell/page-header";
import { DatabaseNotConfigured } from "@/components/database-not-configured";
import {
  NoTags,
  TagList,
  TagListSkeleton,
  TagProposalsLink,
} from "@/components/tags/tag-list";
import { TagSpreadSkeleton } from "@/components/tags/tag-spread";
import { TagViewLinks } from "@/components/tags/tag-views";
import { Skeleton } from "@/components/ui/skeleton";
import { tagPageTexts, tagTexts } from "@/i18n/pl";
import { verifySession } from "@/lib/auth/dal";
import { getDb } from "@/lib/db/client";
import { countTagProposals } from "@/lib/tag-suggestions/queries";
import { hasTags, listTags } from "@/lib/tags/queries";
import { parseTagPageParams, type TagView } from "@/lib/tags/spread-params";

import { TagSpreadSection } from "./tag-spread-section";

// The tags: their list by default, and how their expenses are spread over the
// categories with `?view=spread`. Any other value, a repeated key or none
// shows the list. Above the shown tab stands the link to the proposals of
// tags, also above the empty state, because the first proposal comes before
// the first tag.

type SearchParams = PageProps<"/tags">["searchParams"];

export default function TagsPage({ searchParams }: PageProps<"/tags">) {
  return (
    <>
      <PageHeader
        title={tagTexts.cardTitle}
        titleTerm="tag"
        description={tagPageTexts.description}
      />
      {/* The session, the query string and the data are read at request time, inside this boundary. */}
      <Suspense
        fallback={
          <div className="flex flex-col gap-4">
            <Skeleton className="h-11 w-44 md:h-10" />
            <TagListSkeleton />
          </div>
        }
      >
        <Tags searchParams={searchParams} />
      </Suspense>
    </>
  );
}

/** One tab of the page under the links to both. */
function Tab({ view, children }: { view: TagView; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-4">
      <TagViewLinks view={view} />
      {children}
    </div>
  );
}

async function Tags({ searchParams }: { searchParams: SearchParams }) {
  await verifySession();

  const result = getDb();
  if (!result.ok) {
    return <DatabaseNotConfigured />;
  }

  const proposals = await countTagProposals(result.db);

  // Only the shown tab reads its data; without a tag both say the same.
  const { view, ...requested } = parseTagPageParams(await searchParams);
  if (view === "spread") {
    if (!(await hasTags(result.db))) {
      return (
        <div className="flex flex-col gap-4">
          <TagProposalsLink count={proposals} />
          <NoTags />
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-4">
        <TagProposalsLink count={proposals} />
        <Tab view="spread">
          <Suspense fallback={<TagSpreadSkeleton />}>
            <TagSpreadSection requested={requested} />
          </Suspense>
        </Tab>
      </div>
    );
  }
  const tags = await listTags(result.db);
  if (tags.length === 0) {
    return (
      <div className="flex flex-col gap-4">
        <TagProposalsLink count={proposals} />
        <NoTags />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <TagProposalsLink count={proposals} />
      <Tab view="list">
        <TagList tags={tags} />
      </Tab>
    </div>
  );
}