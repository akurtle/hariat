# @hariat/web

The map and chat frontend: React 19, Vite 8 and MapLibre GL 6.

```bash
pnpm dev          # from the repo root: API + web together (http://localhost:5173)
pnpm --filter @hariat/web test        # unit tests (Vitest, Node)
pnpm --filter @hariat/web typecheck   # app (browser types) + tooling (Node types)
pnpm --filter @hariat/web build       # typecheck, then production bundle in dist/
```

Settings come from `VITE_*` variables in the repo-root `.env` (see `.env.example`).
They are baked into the browser bundle, so never put secrets in them.

## Layout

```
src/
  main.tsx              entry: global styles, then <App/>, or the architecture page at /architecture
  app/App.tsx           composes the features; owns the map and panel refs
  config/
    env.ts              typed settings from VITE_* variables (defaults live here)
    parse.ts            pure parsers for those strings
  lib/http.ts           fetch helper: JSON, timeout, readable errors
  components/           shared UI: Brand, Panel (the floating panel and its tabs)
  features/
    chat/               the conversation
      api.ts            POST /api/chat
      useChat.ts        conversation state and actions
      sourceLabel.ts    "who answered" line (AI vs basic search)
      types.ts
      components/       ChatView, Welcome, Answer, ResultList, Composer, TypingIndicator
      chat.css
    directions/         the manual From / stops / To form (no AI): the AI fallback
      api.ts            POST /api/places/search and /api/route
      stops.ts          the form as data: reducer, labels, route request, pins (tested)
      format.ts         distance, duration and arrival text (tested)
      usePlaceSuggestions.ts  type-ahead search: debounced, cancels stale requests
      useDirections.ts  form state plus the route for the current form only
      components/       DirectionsView, PlaceField (ARIA combobox), RouteSummary
      directions.css
    map/                the MapLibre map
      components/MapView.tsx
      markers.ts        pin DOM elements
      padding.ts        keeps pins clear of the panel
      routeLine.ts      draws the route line (a GeoJSON layer)
      map.css
    location/           "where am I", only when the user taps the locate button
      geolocate.ts      promise wrapper over the Geolocation API, readable errors
      useLocation.ts    status, position (memory only) and the notice text
      components/       LocateButton (a map control), LocationNotice
      location.css
    places/pins.ts      search results to lettered, coloured pins (chat and map share it)
    architecture/       /architecture: the system map, each flow played step by step, background work
      data.ts           every part, connection and flow step (keep in step with docs/ARCHITECTURE.md)
      layout.ts         edge paths and how a step crosses the map (tested)
      tripTimeline.ts   a made-up drive through trip mode, played by config.trips (tested)
      components/       SystemMap (SVG), FlowPanel (step lanes), Background
      architecture.css
  styles/
    tokens.css          design tokens: colours, type, radii, shadow
    base.css            element defaults, app shell, reduced motion
```

## Conventions

- **Features own their code and styles.** A feature's components import its CSS;
  only `components/` and `features/places/` are shared across features.
- **Imports** use the `@/` alias for anything outside the current feature
  (`@/config/env`), and relative paths within it (`../useChat`).
- **API types** come from `@hariat/shared`, the same definitions the API validates
  against. Don't redeclare them here.
- **Styles**: plain CSS with BEM-style class names and the tokens in
  `styles/tokens.css`. Change colours there; `pins.ts` refers to them by name.
  Global styles load first, feature styles after their library CSS (so `map.css`
  wins over `maplibre-gl.css`).
- **Tests** sit next to the code as `*.test.ts` and cover pure logic. Components stay
  thin so the logic they use can be tested without a browser.
- **Lint**: the root ESLint config adds the React Hooks rules for `src/`.
