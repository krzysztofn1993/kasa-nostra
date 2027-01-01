import { Suspense } from "react";

import { PageHeader } from "@/components/app-shell/page-header";
import { ScrollToHash } from "@/components/scroll-to-hash";
import { TAG_PROPOSAL_ANCHOR_PREFIX } from "@/components/tags/tag-proposal-link";
import { TagProposalsSkeleton } from "@/components/tags/tag-proposals";
import { TagSearchSkeleton } from "@/components/tags/tag-search-form";
import { tagProposalTexts } from "@/i18n/pl";

import { Proposals } from "./proposals";

/** The heading of the page, which takes the focus after the last card is decided. */
const HEADING_ID = "tag-proposals-heading";

export default function TagProposalsPage() {
  return (
    <>
      <PageHeader
        title={tagProposalTexts.title}
        titleTerm="tagProposal"
        titleId={HEADING_ID}
        description={tagProposalTexts.description}
        back={{ href: "/tags", label: tagProposalTexts.back }}
      />
      {/* The link of a transaction leads to its card, which streams in. */}
      <ScrollToHash prefix={TAG_PROPOSAL_ANCHOR_PREFIX} />
      {/* The proposals read the session and the data at request time. */}
      <Suspense
        fallback={
          <div className="flex flex-col gap-6">
            <TagSearchSkeleton />
            <TagProposalsSkeleton />
          </div>
        }
      >
        <Proposals headingId={HEADING_ID} />
      </Suspense>
    </>
  );
}
