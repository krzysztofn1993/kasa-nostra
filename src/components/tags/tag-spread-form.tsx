// The selection of the spread of the tags: the dates, which may be empty, and
// the currency. Takes the data as props and reads nothing, so the kitchen sink
// can show it.

import Form from "next/form";
import { useId } from "react";

import { SelectionField } from "@/components/selection-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { tagSpreadTexts } from "@/i18n/pl";
import { tagSpreadHref } from "@/lib/tags/spread-params";
import type { TagSpreadSelection } from "@/lib/tags/spread-queries";

export function TagSpreadForm({
  selection,
  currencies,
}: {
  selection: TagSpreadSelection;
  currencies: readonly string[];
}) {
  const { currency, from, to } = selection;
  // The IDs that tie each label to its control, unique in the document: by
  // the page, as Next keeps a page left by client navigation hidden in it
  // (where the same place in the tree gives the same `useId`), and by the
  // form, as the kitchen sink shows several of them on one page.
  const id = `selection-tag-spread${useId()}`;
  return (
    // Keyed by the selection: a page kept hidden after navigation must not keep stale values.
    <Form
      key={tagSpreadHref(selection)}
      action="/tags"
      className="grid grid-cols-2 gap-3 sm:flex sm:flex-wrap sm:items-end"
    >
      <input type="hidden" name="view" value="spread" />
      <div className="min-w-0 sm:w-40">
        <SelectionField id={`${id}-from`} label={tagSpreadTexts.from}>
          <Input id={`${id}-from`} type="date" name="from" defaultValue={from ?? ""} />
        </SelectionField>
      </div>
      <div className="min-w-0 sm:w-40">
        <SelectionField id={`${id}-to`} label={tagSpreadTexts.to}>
          <Input id={`${id}-to`} type="date" name="to" defaultValue={to ?? ""} />
        </SelectionField>
      </div>
      <div className="col-span-2">
        <SelectionField id={`${id}-currency`} label={tagSpreadTexts.currency}>
          <NativeSelect
            id={`${id}-currency`}
            name="currency"
            defaultValue={currency}
            className="w-full sm:w-28"
          >
            {currencies.map((code) => (
              <NativeSelectOption key={code} value={code}>
                {code}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </SelectionField>
      </div>
      <Button type="submit" className="col-span-2">
        {tagSpreadTexts.show}
      </Button>
    </Form>
  );
}
