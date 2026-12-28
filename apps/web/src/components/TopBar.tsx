import type { ReactNode } from "react";
import "./TopBar.css";

/** Over the map's top-right corner: what's about the app rather than the trip. */
export function TopBar({ children }: { children: ReactNode }) {
  return (
    <nav className="top-bar" aria-label="App">
      <a className="top-bar__item" href="/architecture">
        How it works
      </a>
      {children}
    </nav>
  );
}
