import { stopColor } from "@/features/places/pins";
import "./Brand.css";

/** Four row houses in the stop colours (St. John's jellybean row), then the name. */
const HOUSES = [
  { x: 0, peak: 3 },
  { x: 8, peak: 5 },
  { x: 16, peak: 2 },
  { x: 24, peak: 4 },
];

export function Brand() {
  return (
    <div className="brand">
      <svg className="brand__mark" viewBox="0 0 32 20" aria-hidden="true">
        {HOUSES.map((h, i) => (
          <polygon
            key={h.x}
            fill={stopColor(i)}
            points={`${h.x},20 ${h.x},${h.peak + 4} ${h.x + 4},${h.peak} ${h.x + 8},${h.peak + 4} ${h.x + 8},20`}
          />
        ))}
      </svg>
      <span className="brand__name">Hariat</span>
    </div>
  );
}
