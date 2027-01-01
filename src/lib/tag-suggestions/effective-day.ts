// The day the suggestions of tags go by, in SQL. Imports only packages and
// relative `.ts` paths, for plain `node` scripts and the database tests.

import { sql } from "drizzle-orm";

import { transactions } from "../db/schema.ts";

/** The day of a transaction, `YYYY-MM-DD`: of the operation, or of the booking without one. */
export const effectiveDay = sql<string>`coalesce(${transactions.operationDate}, ${transactions.bookingDate})::text`;
