// `GET /api/tag-search`: whether the app is asking the model about tags right
// now, in a period the user chose or after a download, how far it is, and how
// the last such job ended, from the memory of this process (`search-state.ts`).
// The page of the proposals polls it while a job runs. A Route Handler, not a
// Server Action: actions run one at a time per client, so a poll would hold up
// a decision about a card.
//
// The session is checked first; without one the browser is sent to `/login`
// (a 307 that `fetch` follows), which the page takes for no answer and stops.
// It reads no database and never caches.

import { verifySession } from "@/lib/auth/dal";
import { type TagJobStates, tagJobStates } from "@/lib/tag-suggestions/search-state";

export async function GET(): Promise<Response> {
  await verifySession();

  const body: TagJobStates = tagJobStates(Date.now());
  return Response.json(body, { headers: { "Cache-Control": "no-store" } });
}
