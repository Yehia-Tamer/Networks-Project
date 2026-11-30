// Light / dark / follow the phone. Stored as a preference that survives logout.
import { useCallback, useState } from "react";
import { loadJSON, prefKey, saveJSON } from "../realtime/storage";
import { supportsViewTransitions, withTransition } from "../motion/viewTransition";
import { EASE_OUT, prefersReducedMotion } from "../motion/hooks";

const KEY = prefKey("theme");

export function applyTheme(theme) {
  const root = document.documentElement;
  if (theme === "light" || theme === "dark") root.dataset.theme = theme;
  else delete root.dataset.theme;
  // Keep the phone's status bar colour in step with the app.
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => {
    const metaIsDark = (m.getAttribute("media") || "").includes("dark");
    const dark = theme === "system" ? metaIsDark : theme === "dark";
    m.setAttribute("content", dark ? "#181b21" : "#ffffff");
  });
}

export const loadTheme = () => loadJSON(KEY, "system");

export function useTheme() {
  const [theme, setThemeState] = useState(loadTheme);
  // With a tap position, the new theme spreads out from the finger as a growing circle.
  const setTheme = useCallback((t, event) => {
    saveJSON(KEY, t);
    setThemeState(t);
    if (!supportsViewTransitions || prefersReducedMotion() || !event?.clientX) { applyTheme(t); return; }
    const x = event.clientX;
    const y = event.clientY;
    const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
    const root = document.documentElement;
    const transition = withTransition(() => applyTheme(t), { mode: "theme" });
    transition.ready.then(() => {
      root.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        { duration: 480, easing: EASE_OUT, pseudoElement: "::view-transition-new(root)" },
      );
    }).catch(() => {});
    transition.finished.finally(() => { if (root.dataset.vt === "theme") root.dataset.vt = ""; });
  }, []);
  return [theme, setTheme];
}
