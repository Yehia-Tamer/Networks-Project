import { useEffect, useState } from "react";
import { searchUsers } from "../api/endpoints";
import { useDebounced } from "../ui/hooks";
import { useChats } from "./ChatsContext";

// GET /users?search=..., debounced while typing. Leaves out the logged-in user.
export function useUserSearch(text, me) {
  const query = useDebounced(text.trim(), 220);
  const { rememberUsers } = useChats();
  const [state, setState] = useState({ results: [], loading: true, error: "" });

  useEffect(() => {
    const ctrl = new AbortController();
    setState((s) => ({ ...s, loading: true, error: "" }));
    searchUsers(query, { signal: ctrl.signal })
      .then((list) => {
        rememberUsers(list);
        setState({ results: list.filter((u) => u.user_id !== me), loading: false, error: "" });
      })
      .catch((err) => {
        if (err.name !== "AbortError") setState({ results: [], loading: false, error: err.message });
      });
    return () => ctrl.abort();
  }, [query, me, rememberUsers]);

  return state;
}
