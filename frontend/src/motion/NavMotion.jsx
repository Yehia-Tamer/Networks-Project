// Decides HOW a page change animates, from where we were and where we are going, and writes it
// on <html data-vt="..."> for motion.css. Runs in a layout effect, i.e. inside the transition's
// update, before the browser takes the "after" picture.
//
//   push / pop      phones: deeper screen slides in from the right / back out to the right
//   side-push/-pop  wide screens: only the left column changes (chat list <-> new chat ...)
//   main            wide screens: another chat opens on the right
//   info-open/-close  the chat info panel slides over the chat
//   enter / fade    logging in, switching login <-> register, anything else
import { useLayoutEffect, useRef } from "react";
import { useLocation } from "react-router-dom";

const AUTH = /^\/(login|register)$/;
const chatId = (p) => p.match(/^\/chat\/([^/]+)/)?.[1] ?? null;
const isInfo = (p) => /^\/chat\/[^/]+\/info$/.test(p);

// How deep a screen sits in the phone's navigation stack.
function depth(p) {
  if (p === "/" || AUTH.test(p)) return 0;
  if (p === "/new" || p === "/settings" || /^\/chat\/[^/]+$/.test(p)) return 1;
  return 2; // /new/group, /chat/:id/info, /metrics
}

// Which screen the left column shows on wide layouts, and how deep it is.
function side(p) {
  if (p.startsWith("/new/group")) return ["group", 2];
  if (p === "/new") return ["new", 1];
  if (p === "/settings") return ["settings", 1];
  return ["list", 0];
}

export function motionFor(from, to, wide) {
  if (AUTH.test(from) && AUTH.test(to)) return "fade";
  if (AUTH.test(from)) return "enter";
  if (AUTH.test(to)) return "fade";

  if (chatId(from) && chatId(from) === chatId(to) && isInfo(from) !== isInfo(to)) {
    return isInfo(to) ? "info-open" : "info-close";
  }

  if (!wide || from === "/metrics" || to === "/metrics") {
    const a = depth(from);
    const b = depth(to);
    return b > a ? "push" : b < a ? "pop" : "fade";
  }

  const [fromSide, fromDepth] = side(from);
  const [toSide, toDepth] = side(to);
  const modes = [];
  if (fromSide !== toSide) modes.push(toDepth >= fromDepth ? "side-push" : "side-pop");
  if (chatId(from) !== chatId(to)) modes.push("main");
  return modes.join(" ") || "fade";
}

export default function NavMotion() {
  const { pathname } = useLocation();
  const prev = useRef(pathname);

  useLayoutEffect(() => {
    if (prev.current === pathname) return;
    const wide = window.matchMedia("(min-width: 900px)").matches;
    document.documentElement.dataset.vt = motionFor(prev.current, pathname, wide);
    prev.current = pathname;
  }, [pathname]);

  return null;
}
