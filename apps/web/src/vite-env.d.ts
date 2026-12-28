/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_MAP_STYLE_URL?: string;
  readonly VITE_MAP_CENTER?: string;
  readonly VITE_MAP_ZOOM?: string;
  readonly VITE_MAP_FOCUS_ZOOM?: string;
  readonly VITE_SUGGESTIONS?: string;
  readonly VITE_CHAT_TIMEOUT_MS?: string;
  readonly VITE_SUGGEST_DELAY_MS?: string;
  readonly VITE_LOCATION_TIMEOUT_MS?: string;
  readonly VITE_LOCATION_MAX_AGE_MS?: string;
  readonly VITE_ARRIVE_RADIUS_M?: string;
  readonly VITE_REROUTE_MS?: string;
  readonly VITE_OFF_ROUTE_M?: string;
  readonly VITE_OFF_ROUTE_FIXES?: string;
  readonly VITE_OFF_ROUTE_MIN_GAP_MS?: string;
  readonly VITE_LOCATION_MESSAGE_MS?: string;
  readonly VITE_LOCATION_WATCH_MAX_AGE_MS?: string;
  readonly VITE_SEARCH_TIMEOUT_MS?: string;
  readonly VITE_ROUTE_TIMEOUT_MS?: string;
  readonly VITE_TRIPS_TIMEOUT_MS?: string;
  readonly VITE_WATCH_TIMEOUT_MS?: string;
  readonly VITE_DEMO_TOOLS?: string;
  readonly VITE_CONFIRM_TIMEOUT_MS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
