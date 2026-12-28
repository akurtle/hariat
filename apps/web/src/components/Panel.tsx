import { useId, useRef, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { Brand } from "./Brand";
import "./Panel.css";

export interface PanelTab<K extends string> {
  key: K;
  label: string;
}

interface Props<K extends string> {
  tabs: PanelTab<K>[];
  /** Null while something else fills the panel (the account). */
  current: K | null;
  onChange: (key: K) => void;
  /** The map measures the panel so pins never sit underneath it. */
  panelRef: Ref<HTMLElement>;
  /** Next to the brand: the account button. */
  actions?: ReactNode;
  children: ReactNode;
}

/** The floating panel: brand, a tab row, then the current view. */
export function Panel<K extends string>(props: Props<K>) {
  const { tabs, current, onChange, panelRef, actions, children } = props;
  const id = useId();
  const tabRefs = useRef(new Map<K, HTMLButtonElement>());

  // Arrow keys move between tabs (the WAI-ARIA tabs pattern).
  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const i = tabs.findIndex((t) => t.key === current);
    const next = tabs[(i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length]!;
    onChange(next.key);
    tabRefs.current.get(next.key)?.focus();
  }

  return (
    <aside ref={panelRef} className="panel" aria-label="Trip assistant">
      <header className="panel__header">
        <Brand />
        <span className="panel__links">
          <a className="panel__about" href="/architecture">
            How it works
          </a>
          {actions}
        </span>
      </header>
      <div className="tabs" role="tablist" aria-label="Mode" onKeyDown={onKeyDown}>
        {tabs.map((tab) => (
          <button
            key={tab.key}
            ref={(el) => {
              if (el) tabRefs.current.set(tab.key, el);
              else tabRefs.current.delete(tab.key);
            }}
            type="button"
            role="tab"
            id={`${id}-${tab.key}`}
            className="tabs__tab"
            aria-selected={tab.key === current}
            aria-controls={`${id}-panel`}
            tabIndex={tab.key === (current ?? tabs[0]?.key) ? 0 : -1}
            onClick={() => onChange(tab.key)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div
        id={`${id}-panel`}
        className="panel__body"
        {...(current
          ? { role: "tabpanel", "aria-labelledby": `${id}-${current}` }
          : { role: "region", "aria-label": "Account" })}
      >
        {children}
      </div>
    </aside>
  );
}
