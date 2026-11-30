// Page-to-page motion with the browser's View Transitions API.
//
// How it works: the browser takes a picture of the page, we change the DOM synchronously
// (flushSync), it takes a picture of the new page, then animates between the two pictures on
// the compositor (GPU). The chat itself never waits for an animation: sockets, state and
// rendering carry on as normal, the new page is live while it slides in, and taps go straight
// through to it (see ::view-transition in motion.css).
//
// Browsers without View Transitions (older iOS) simply navigate, with a CSS slide on the new
// screen instead.
import { useCallback } from "react";
import { flushSync } from "react-dom";
import { useNavigate } from "react-router-dom";

export const supportsViewTransitions =
  typeof document !== "undefined" && typeof document.startViewTransition === "function";

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

let running = null;

// Run a DOM-changing update inside a view transition (or directly, when unsupported).
export function withTransition(update, { mode } = {}) {
  if (!supportsViewTransitions) { update(); return null; }
  // A tap during an animation finishes the old one at once instead of queueing behind it.
  running?.skipTransition();
  if (mode) document.documentElement.dataset.vt = mode;
  const transition = document.startViewTransition(() => flushSync(update));
  running = transition;
  transition.finished.finally(() => { if (running === transition) running = null; });
  return transition;
}

// The chat always wins over an animation: called when a message is sent or arrives, it jumps a
// running page transition to its end, so the message is never competing with one for the
// main thread or the GPU. (The page is already in its final state; only the slide is cut short.)
export function finishTransitionNow() {
  running?.skipTransition();
}

// navigate(), but animated. Drop-in for useNavigate() in screens.
export function useGo() {
  const navigate = useNavigate();
  return useCallback((to, opts) => {
    // go(-1) is a history move: it fires popstate, and installBackTransitions animates that.
    if (typeof to === "number") { navigate(to); return; }
    withTransition(() => navigate(to, opts));
  }, [navigate]);
}

// The in-app back arrow: step back through history like the phone's back button does (so
// history doesn't pile up), or go to `fallback` when this page was opened directly.
export function useBack(fallback) {
  const go = useGo();
  return useCallback(() => {
    if ((window.history.state?.idx ?? 0) > 0) go(-1);
    else go(fallback, { replace: true });
  }, [go, fallback]);
}

// The browser's back/forward buttons (and Android's back gesture) fire `popstate`, which the
// router handles on its own. We catch it first, start a transition, and hand the same event
// to the router inside it, so going back animates like the in-app back arrow.
let passThrough = false;
export function installBackTransitions() {
  if (!supportsViewTransitions) return;
  window.addEventListener("popstate", (event) => {
    // iOS swipe-back already animated the page; animating again would play it twice.
    if (passThrough || event.hasUAVisualTransition || reducedMotion()) return;
    event.stopImmediatePropagation();
    withTransition(() => {
      passThrough = true;
      try {
        window.dispatchEvent(new PopStateEvent("popstate", { state: event.state }));
      } finally {
        passThrough = false;
      }
    });
  }, { capture: true });
}
