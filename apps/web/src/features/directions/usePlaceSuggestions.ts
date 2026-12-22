import { PLACE_SEARCH_LIMITS, type LatLng, type Place } from "@hariat/shared";
import { useEffect, useRef, useState } from "react";
import { config } from "@/config/env";
import { isAbort } from "@/lib/http";
import { searchPlaces } from "./api";

export interface Suggestions {
  places: Place[];
  /** True from the first keystroke until the answer for the current text arrives. */
  loading: boolean;
  error: string | null;
}

interface Result {
  query: string;
  places: Place[];
  error: string | null;
}

/**
 * Type-ahead place search for one field. Waits for a pause in typing, cancels
 * the previous request when the text changes, and ignores answers for text the
 * field no longer shows.
 */
export function usePlaceSuggestions(
  text: string,
  active: boolean,
  getNear: () => LatLng | undefined,
): Suggestions {
  const [result, setResult] = useState<Result | null>(null);
  const query = text.trim();
  const searchable = active && query.length >= PLACE_SEARCH_LIMITS.queryMinChars;

  const getNearRef = useRef(getNear);
  useEffect(() => {
    getNearRef.current = getNear;
  });

  useEffect(() => {
    if (!searchable) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      searchPlaces({ query, near: getNearRef.current() }, controller.signal)
        .then(({ places }) => setResult({ query, places, error: null }))
        .catch((err: unknown) => {
          if (isAbort(err)) return;
          setResult({ query, places: [], error: (err as Error).message });
        });
    }, config.directions.suggestDelayMs);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, searchable]);

  const current = searchable && result?.query === query ? result : null;
  return {
    places: current?.places ?? [],
    loading: searchable && !current,
    error: current?.error ?? null,
  };
}
