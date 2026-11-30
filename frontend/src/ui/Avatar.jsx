import { colorVars, initials } from "./format";

// Round for people, rounded-square for group chats, so the two read differently at a glance.
export default function Avatar({ name, colorId, size = 48, group = false, online = false, ring }) {
  return (
    <span
      className={`avatar${group ? " is-group" : ""}`}
      style={{ "--size": `${size}px`, "--dot-ring": ring, ...colorVars(colorId) }}
      aria-hidden="true"
    >
      {initials(name)}
      {online && <span className="avatar-dot" />}
    </span>
  );
}
