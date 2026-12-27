import { useEffect, useState } from "react";
import { HttpError } from "@/lib/http";

export interface Loaded<T> {
  data: T | null;
  error: string | null;
}

/** Loads once per key; the old data goes as soon as the key changes. */
export function useLoad<T>(key: string | null, load: () => Promise<T>): Loaded<T> {
  const [state, setState] = useState<Loaded<T> & { key: string | null }>({
    key: null,
    data: null,
    error: null,
  });
  useEffect(() => {
    if (key === null) return;
    let stale = false;
    load().then(
      (data) => !stale && setState({ key, data, error: null }),
      (err: unknown) => {
        if (stale) return;
        // Without TRACE_VIEWER=on the endpoints don't exist.
        const off = err instanceof HttpError && err.status === 404;
        const error = off
          ? "Nothing here. The trace viewer needs TRACE_VIEWER=on in .env, and an API restart."
          : (err as Error).message;
        setState({ key, data: null, error });
      },
    );
    return () => {
      stale = true;
    };
    // `load` is a new function each render; the key says when it means something else.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state.key === key ? state : { data: null, error: null };
}
