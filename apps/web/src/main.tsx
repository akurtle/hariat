// Global styles first, so feature styles (imported by their components) come after.
import "@/styles/tokens.css";
import "@/styles/base.css";
import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/app/App";

// Three pages, picked by path: /architecture explains the system, /traces shows what the planner
// did (development only); anything else is the app.
// The first two load as their own chunks, so the map app doesn't carry them.
const ArchitecturePage = lazy(() =>
  import("@/features/architecture/ArchitecturePage").then((m) => ({ default: m.ArchitecturePage })),
);
const InspectPage = lazy(() =>
  import("@/features/inspect/InspectPage").then((m) => ({ default: m.InspectPage })),
);
const path = window.location.pathname.replace(/\/$/, "");
const Page = path === "/architecture" ? ArchitecturePage : path === "/traces" ? InspectPage : null;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {Page ? (
      <Suspense fallback={null}>
        <Page />
      </Suspense>
    ) : (
      <App />
    )}
  </StrictMode>,
);
