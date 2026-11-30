import { useEffect, useLayoutEffect, useRef, useState } from "react";

export const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";
export const EASE_IN_OUT = "cubic-bezier(0.77, 0, 0.175, 1)";
export const prefersReducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// "stagger" for the first moment after a screen mounts, then nothing, so content that shows
// up later (search results, a member added) appears instantly instead of re-playing the cascade.
export function useEntrance(ms = 600) {
  const [on, setOn] = useState(true);
  useEffect(() => {
    const t = setTimeout(() => setOn(false), ms);
    return () => clearTimeout(t);
  }, [ms]);
  return on ? "stagger" : "";
}

// FLIP for a reordering list (the chat list when a chat jumps to the top).
// After React has moved the rows, each row is put back where it was with a transform and
// animated to its new place. The DOM is already final: nothing waits for the animation.
// Returns a ref callback to put on each row: ref={flip(id)}.
export function useFlipList(order) {
  const nodes = useRef(new Map());
  const tops = useRef(null);
  const lastOrder = useRef(null);
  const refs = useRef(new Map());

  useLayoutEffect(() => {
    const key = order.join(",");
    if (key === lastOrder.current) return; // same order: no layout reads at all
    const next = new Map();
    for (const [id, el] of nodes.current) next.set(id, el.offsetTop);

    if (tops.current && !prefersReducedMotion()) {
      let entering = 0;
      for (const [id, top] of next) {
        const el = nodes.current.get(id);
        const before = tops.current.get(id);
        if (before == null) {
          // A chat that wasn't in the list a moment ago.
          el.animate(
            [{ opacity: 0, transform: "translateY(-10px)" }, { opacity: 1, transform: "none" }],
            { duration: 260, easing: EASE_OUT, delay: Math.min(entering++, 6) * 30, fill: "backwards" },
          );
        } else if (before !== top) {
          const movingUp = before > top;
          if (movingUp) el.style.zIndex = "1"; // the row jumping to the top passes over the others
          const anim = el.animate(
            [{ transform: `translateY(${before - top}px)` }, { transform: "none" }],
            { duration: 340, easing: EASE_IN_OUT },
          );
          anim.onfinish = anim.oncancel = () => { el.style.zIndex = ""; };
        }
      }
    }
    tops.current = next;
    lastOrder.current = key;
  });

  return (id) => {
    if (!refs.current.has(id)) {
      refs.current.set(id, (el) => {
        if (el) nodes.current.set(id, el);
        else nodes.current.delete(id);
      });
    }
    return refs.current.get(id);
  };
}
