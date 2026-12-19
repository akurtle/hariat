import type { Pin } from "@/features/places/pins";

/**
 * The DOM for one map pin: a coloured teardrop with its letter, and a name tag
 * shown on hover or selection (styled in map.css). Text is set with textContent,
 * never innerHTML, because place names come from an outside service.
 */
export function createPinElement(pin: Pin, onClick: () => void): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "pin";
  el.style.setProperty("--pin", pin.color);
  el.setAttribute("aria-label", `${pin.letter}: ${pin.place.name}`);

  const head = document.createElement("span");
  head.className = "pin__head";
  const letter = document.createElement("span");
  letter.className = "pin__letter";
  letter.textContent = pin.letter;
  head.append(letter);

  const label = document.createElement("span");
  label.className = "pin__label";
  label.textContent = pin.place.name;

  el.append(head, label);
  el.addEventListener("click", (e) => {
    e.stopPropagation();
    onClick();
  });
  return el;
}
