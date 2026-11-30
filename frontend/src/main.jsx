import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/figtree"; // bundled, so it works on a LAN with no internet
import "./styles/tokens.css";
import "./styles/base.css";
import "./motion/motion.css";
import { installBackTransitions, supportsViewTransitions } from "./motion/viewTransition";
import { applyTheme, loadTheme } from "./ui/theme";
import App from "./App";

applyTheme(loadTheme()); // before the first paint, so dark mode doesn't flash white
if (supportsViewTransitions) document.documentElement.classList.add("vt");
installBackTransitions(); // before the router starts listening, so our listener runs first

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
