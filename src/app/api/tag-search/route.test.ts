// `GET /api/tag-search` on its own, without Proxy in front of it: without a
// session it ends at the check, before anything is read, and with one it gives
// the jobs of this process, never cached.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/tag-search/route";
import { openTagSearch } from "@/lib/tag-suggestions/search-state";

const session = vi.hoisted(() => ({ verify: vi.fn() }));
vi.mock("@/lib/auth/dal", () => ({ verifySession: session.verify }));

const PERIOD = { from: "2025-07-01", to: "2025-07-31" };

const clearJobs = () =>
  (globalThis as { __knTagJobs?: Map<unknown, unknown> }).__knTagJobs?.clear();

beforeEach(() => {
  clearJobs();
  openTagSearch(PERIOD, Date.now(), () => undefined);
});
afterEach(clearJobs);

describe("GET /api/tag-search", () => {
  it("gives no state without a session", async () => {
    // As `redirect()` of the session check ends a request.
    const redirected = new Error("NEXT_REDIRECT");
    session.verify.mockRejectedValue(redirected);
    await expect(GET()).rejects.toBe(redirected);
  });

  it("gives the jobs with a session, never cached", async () => {
    session.verify.mockResolvedValue({ username: "test-admin" });
    const response = await GET();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      search: { state: "running", period: PERIOD, done: 0, total: 0 },
      download: null,
    });
  });
});
