import { AlertCircle, Check, CheckCheck, Clock3 } from "lucide-react";

const LABEL = {
  sending: "Sending",
  sent: "Saved on the server",
  read: "Read",
  failed: "Not sent",
};

// Delivery state of one of my messages. The icon is keyed by state so each change pops in:
// the moment the server's ack arrives is visible.
export default function Ticks({ state, size = 15 }) {
  const Icon = { sending: Clock3, sent: Check, read: CheckCheck, failed: AlertCircle }[state] ?? Check;
  return (
    <span className={`ticks is-${state}`} title={LABEL[state]} aria-label={LABEL[state]} role="img">
      <Icon key={state} size={state === "sending" ? size - 3 : size} strokeWidth={state === "sending" ? 2.25 : 2.5} />
    </span>
  );
}
