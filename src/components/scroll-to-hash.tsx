"use client";

import { useEffect } from "react";

// A link with an anchor into content that streams in inside <Suspense> (such
// as `/budget?…#pula`) makes the browser scroll while only the skeleton is on
// the page, so it lands at the end of the skeleton. Rendered outside that
// boundary, this waits for the element of the anchor to appear and scrolls it
// to the top of the viewport (its `scroll-margin` kept), smoothly unless the
// user prefers reduced motion. With a `prefix` it takes any anchor that starts
// with it, for content that holds one element per record. On a second visit the
// page comes back with its old content, hidden while the new one streams in, so
// it waits for the element to be shown, too. It never takes the scroll back
// from a user who scrolled or acted on the page meanwhile, and acts once per
// page visit.

/** The inputs of a user who scrolls or acts on the page. */
const USER_INPUT_EVENTS = ["wheel", "touchmove", "keydown", "pointerdown"] as const;

export function ScrollToHash(props: { id: string } | { prefix: string }) {
  const expected = "id" in props ? props.id : props.prefix;
  const whole = "id" in props;
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (whole ? id !== expected : !id.startsWith(expected)) {
      return;
    }
    let done = false;
    const observer = new MutationObserver(() => tryScroll());
    function stop() {
      done = true;
      observer.disconnect();
      for (const event of USER_INPUT_EVENTS) {
        window.removeEventListener(event, stop, { capture: true });
      }
    }
    function tryScroll() {
      const target = done ? null : document.getElementById(id);
      // One in a hidden part of the page has no box to scroll to.
      if (target === null || target.getClientRects().length === 0) {
        return;
      }
      stop();
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      target.scrollIntoView({ block: "start", behavior: reduced ? "auto" : "smooth" });
    }
    for (const event of USER_INPUT_EVENTS) {
      window.addEventListener(event, stop, { capture: true, passive: true });
    }
    tryScroll();
    if (!done) {
      // React hides and shows a part of the page by the style of its elements.
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["style"],
      });
    }
    return stop;
  }, [expected, whole]);
  return null;
}
