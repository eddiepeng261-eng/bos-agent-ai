import type { CSSProperties } from "react";
import type { ThinkingLevel } from "../../shared/model-config";
import { useUiReducedMotion } from "../ui/motion";
import motionData from "./model-effort-motion.json";

/** Figma's sparse square cells, with continuously staggered lifetimes.
 * A finite exported timeline cannot be replayed as an emitter: its terminal
 * holds collect particles at the edge. Each cell instead wraps while invisible. */
export function ModelEffortPixels({ level }: { level: ThinkingLevel }) {
  const reducedMotion = useUiReducedMotion();
  if (reducedMotion) return null;
  const pixels = motionData[level].pixels.filter((_, index) => index % 2 === 0).slice(0, 10);
  return (
    <span className="model-picker-pixels" aria-hidden="true">
      {pixels.map((pixel, index) => (
        <span
          key={pixel.id}
          className="model-picker-flow-pixel"
          data-node-id={pixel.id}
          style={
            {
              top: `calc(${(pixel.top / 28) * 100}% - ${(pixel.top / 28) * 4}px)`,
              backgroundColor: pixel.color,
              "--pixel-alpha": pixel.opacity,
              // Decouple flight phase from lane order so cells do not form a marching diagonal.
              animationDuration: `${1.2 + (index % 3) * 0.08}s`,
              animationDelay: `${-((index * 0.61803398875 + 0.5) % 1) * (1.2 + (index % 3) * 0.08)}s`,
            } as CSSProperties
          }
        />
      ))}
    </span>
  );
}
