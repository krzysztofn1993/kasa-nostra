import { Plus } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";

import { PageHeader } from "@/components/app-shell/page-header";
import { DatabaseNotConfigured } from "@/components/database-not-configured";
import { TransactionFiltersView } from "@/components/transactions/transaction-filters";
import {
  NoTransactions,
  TransactionList,
  TransactionListSkeleton,
} from "@/components/transactions/transaction-list";
import { Button } from "@/components/ui/button";
import { transactionListIntro } from "@/i18n/pl";
import { verifySession } from "@/lib/auth/dal";
import { categoryApprovalOptions } from "@/lib/catalog/category-options";
import {
  listAccounts,
  listCategoryTree,
  listLabeledCategoryLabels,
  listPeople,
} from "@/lib/catalog/queries";
import { getDb } from "@/lib/db/client";
import { listReportingCurrencies } from "@/lib/reporting/month-totals";
import { listTags } from "@/lib/tags/queries";
import {
  hasFilters,
  parseTransactionFilters,
  parseTransactionsPage,
  tagsFilter,
  TRANSACTION_LIST_ID,
  type TransactionFilters,
} from "@/lib/transactions/filters";
import { listTaxLabels, listTransactions } from "@/lib/transactions/queries";

type SearchParams = PageProps<"/transactions">["searchParams"];

export default function TransactionsPage({ searchParams }: PageProps<"/transactions">) {
  // The header reads no query string, so it stays outside the boundary; what
  // depends on the filters (the form, the count, an empty result) is inside it.
  return (
    <>
      <PageHeader
        title="Transakcje"
        description={transactionListIntro}
        actions={
          <Button asChild>
            <Link href="/transactions/new">
              <Plus aria-hidden="true" data-icon="inline-start" />
              Dodaj transakcję
            </Link>
          </Button>
        }
      />
      {/* The session, the query string and the data are read at request time, inside this boundary. */}
      <Suspense fallback={<TransactionListSkeleton />}>
        <Transactions searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function Transactions({ searchParams }: { searchParams: SearchParams }) {
  await verifySession();

  const result = getDb();
  if (!result.ok) {
    return <DatabaseNotConfigured />;
  }
  const { db } = result;

  const params = await searchParams;
  const requested = parseTransactionsPage(params);
  const parsed = parseTransactionFilters(params);

  // The labels and the tax labels serve the manual approval of a row, the tags
  // the panel "Tagi" of one and the field "Tagi" of the filters.
  const [accounts, people, categories, currencies, labels, taxLabels, allTags] = await Promise.all([
    listAccounts(db),
    listPeople(db),
    listCategoryTree(db),
    listReportingCurrencies(db),
    listLabeledCategoryLabels(db),
    listTaxLabels(db),
    listTags(db),
  ]);

  // An account, person, category, tag or currency the form does not offer is no filter, so
  // the form always shows what the list is filtered by.
  const categoryIds = new Set(
    categories.flatMap((root) => [root.id, ...root.children.map((child) => child.id)]),
  );
  const filters: TransactionFilters = {
    ...parsed,
    account: accounts.some((account) => account.id === parsed.account)
      ? parsed.account
      : undefined,
    person: people.some((person) => person.id === parsed.person) ? parsed.person : undefined,
    category:
      parsed.category !== undefined && categoryIds.has(parsed.category)
        ? parsed.category
        : undefined,
    tags: tagsFilter((parsed.tags ?? []).filter((id) => allTags.some((tag) => tag.id === id))),
    currency:
      parsed.currency !== undefined && currencies.includes(parsed.currency)
        ? parsed.currency
        : undefined,
  };

  const list = await listTransactions(db, filters, requested);
  if (list.total === 0 && !hasFilters(filters)) {
    return <NoTransactions />;
  }
  return (
    <div className="flex flex-col gap-4">
      <TransactionFiltersView
        filters={filters}
        accounts={accounts}
        people={people}
        categories={categories}
        currencies={currencies}
        tags={allTags}
      />
      {/* Shows the empty state itself, so the focus after its last approval stays.
          The wrapper is the anchor of a value click, so the click lands on the
          list with its bar and not on the top of the page. */}
      <div id={TRANSACTION_LIST_ID} className="scroll-mt-4">
        <TransactionList
          {...list}
          filters={filters}
          requestedPage={requested}
          approvalOptions={categoryApprovalOptions(categories, labels)}
          taxLabels={taxLabels}
          allTags={allTags}
        />
      </div>
    </div>
  );
}
