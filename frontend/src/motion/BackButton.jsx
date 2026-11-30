import { ArrowLeft } from "lucide-react";
import { useBack } from "./viewTransition";

export default function BackButton({ fallback = "/", label = "Back", icon: Icon = ArrowLeft }) {
  const back = useBack(fallback);
  return (
    <button type="button" className="icon-btn" onClick={back} aria-label={label}>
      <Icon size={22} />
    </button>
  );
}
