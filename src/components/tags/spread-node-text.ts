// The names of the nodes of the spread of the tags as plain text, for the
// middle of the chart and for the names of the controls.

import { categoryMatrixDirectRowName, tagSpreadTexts } from "@/i18n/pl";
import type { TagSpreadNode } from "@/lib/tags/spread";

/** The names of the nodes whose names are not data. */
const FIXED_NAMES: Record<Extract<TagSpreadNode, { name: null }>["kind"], string> = {
  direct: categoryMatrixDirectRowName,
  uncategorized: tagSpreadTexts.uncategorized,
  remainder: tagSpreadTexts.remainder,
};

export function spreadNodeText(node: TagSpreadNode): string {
  return node.name === null ? FIXED_NAMES[node.kind] : node.name;
}
