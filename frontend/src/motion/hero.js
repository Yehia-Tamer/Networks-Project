// Which chat's avatar flies between the list and the chat header on phones (see motion.css).
// A plain module variable: it must be readable the instant a row is tapped, before React renders.
export const hero = { chatId: null };

export function markHero(rowEl, chatId) {
  document.querySelectorAll(".chat-row[data-hero]").forEach((el) => el.removeAttribute("data-hero"));
  rowEl.setAttribute("data-hero", "");
  hero.chatId = chatId;
}
