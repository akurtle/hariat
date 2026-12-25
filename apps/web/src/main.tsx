// Global styles first, so feature styles (imported by their components) come after.
import "@/styles/tokens.css";
import "@/styles/base.css";
import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/app/App";

// Two pages, picked by path: /architecture explains the system; anything else is the app.
// The architecture page loads as its own chunk, so the map app doesn't carry it.
const ArchitecturePage = lazy(() =>
  import("@/features/architecture/ArchitecturePage").then((m) => ({ default: m.ArchitecturePage })),
);
const onArchitecture = /^\/architecture\/?$/.test(window.location.pathname);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {onArchitecture ? (
      <Suspense fallback={null}>
        <ArchitecturePage />
      </Suspense>
    ) : (
      <App />
    )}
  </StrictMode>,
);
