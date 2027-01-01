// "nowy tag?" with the proposed name: the link from a transaction, in its row
// of the list and in the editor of its tags, to the card of the proposal of a
// new tag it is on (`tag-proposals.tsx`), where the whole group is decided. The
// height is that of a button, the touch target of a phone.

import { Lightbulb } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { tagProposalTexts } from "@/i18n/pl";
import type { TagProposalMark } from "@/lib/tag-suggestions/queries";
import { cn } from "@/lib/utils";

/** What the ID of the card of every proposal starts with. */
export const TAG_PROPOSAL_ANCHOR_PREFIX = "proposal-";

/** The link to the card of `proposal`. `onClick` lets a panel close as the page changes. */
export function TagProposalLink({
  proposal,
  className,
  onClick,
}: {
  proposal: TagProposalMark;
  className?: string;
  onClick?: () => void;
}) {
  return (
    <Button
      asChild
      variant="link"
      className={cn(
        "h-auto min-h-11 max-w-full shrink py-1 text-left underline md:h-auto md:min-h-10",
        className,
      )}
    >
      <Link
        href={`/tags/proposals#${TAG_PROPOSAL_ANCHOR_PREFIX}${proposal.id}`}
        onClick={onClick}
      >
        <Lightbulb aria-hidden="true" data-icon="inline-start" />
        <span className="kn-label">
          {tagProposalTexts.mark} {proposal.name}
        </span>
      </Link>
    </Button>
  );
}
