// The two tabs of the page "Tagi" as links: the list of the tags, and the
// spread of their expenses. The address holds the choice, so only the shown
// tab reads its data.

import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { tagPageTexts } from "@/i18n/pl";
import { type TagView, tagSpreadHref } from "@/lib/tags/spread-params";

/** The links to the tabs, the shown one marked. */
export function TagViewLinks({ view }: { view: TagView }) {
  const links = [
    { linkView: "list", href: "/tags", label: tagPageTexts.viewList },
    { linkView: "spread", href: tagSpreadHref(), label: tagPageTexts.viewSpread },
  ] as const;
  return (
    <nav aria-label={tagPageTexts.viewsName} className="grid grid-cols-2 gap-3 sm:flex">
      {links.map(({ linkView, href, label }) => {
        const current = linkView === view;
        return (
          <Button key={linkView} asChild variant={current ? "secondary" : "outline"}>
            <Link href={href} aria-current={current ? "page" : undefined}>
              {label}
            </Link>
          </Button>
        );
      })}
    </nav>
  );
}

/** The shape of the links while the page loads. */
export function TagViewLinksSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-3 sm:flex">
      <Skeleton className="h-11 sm:w-18 md:h-10" />
      <Skeleton className="h-11 sm:w-24 md:h-10" />
    </div>
  );
}
