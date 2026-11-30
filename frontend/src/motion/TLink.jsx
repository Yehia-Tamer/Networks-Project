import { Link } from "react-router-dom";
import { useGo } from "./viewTransition";

// <Link> whose navigation animates. Ctrl/Cmd/middle clicks still open a new tab as usual.
export default function TLink({ to, replace, onClick, ...props }) {
  const go = useGo();
  return (
    <Link
      to={to}
      replace={replace}
      onClick={(e) => {
        onClick?.(e);
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        go(to, { replace });
      }}
      {...props}
    />
  );
}
