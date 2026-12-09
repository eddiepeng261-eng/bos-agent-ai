import type { CSSProperties } from "react";
import { motion, useReducedMotion } from "motion/react";

const orbitOrder = [0, 1, 2, 5, 8, 7, 6, 3];
const memoryTracks: {
  opacity: number[];
  times: number[];
  ease: ("linear" | "easeInOut")[];
}[] = [
  {
    opacity: [0.15, 0.15, 1, 0.15, 0.15, 1, 0.15, 0.15, 1, 0.15, 0.15],
    times: [0, 0.045, 0.095, 0.215, 0.37, 0.42, 0.54, 0.695, 0.745, 0.865, 1],
    ease: ["linear", "easeInOut", "easeInOut", "linear", "easeInOut", "easeInOut", "linear", "easeInOut", "easeInOut", "linear"],
  },
  {
    opacity: [0.15, 0.15, 1, 0.15, 0.15, 1, 0.15, 0.15, 1, 0.15, 0.15],
    times: [0, 0.09, 0.14, 0.26, 0.415, 0.465, 0.585, 0.74, 0.79, 0.91, 1],
    ease: ["linear", "easeInOut", "easeInOut", "linear", "easeInOut", "easeInOut", "linear", "easeInOut", "easeInOut", "linear"],
  },
  {
    opacity: [0.15, 0.15, 1, 0.15, 0.15, 1, 0.15, 0.15, 1, 0.15, 0.15],
    times: [0, 0.135, 0.185, 0.305, 0.46, 0.51, 0.63, 0.785, 0.835, 0.955, 1],
    ease: ["linear", "easeInOut", "easeInOut", "linear", "easeInOut", "easeInOut", "linear", "easeInOut", "easeInOut", "linear"],
  },
  {
    opacity: [0.15, 1, 0.15, 0.15, 1, 0.15, 0.15, 1, 0.15, 0.15],
    times: [0, 0.05, 0.17, 0.325, 0.375, 0.495, 0.65, 0.7, 0.82, 1],
    ease: ["easeInOut", "easeInOut", "linear", "easeInOut", "easeInOut", "linear", "easeInOut", "easeInOut", "linear"],
  },
];
const memoryTrackByCell = [0, 1, 2, 3, 0, 1, 0, 1, 2];

/** Cube PixelLoader 23902:1108. Decorative only; the caller owns status. */
export function CubePixelLoader({
  variant = "drive",
  size = "md",
}: {
  variant?: "drive" | "dots" | "orbit" | "memory";
  size?: "sm" | "md";
}) {
  const reducedMotion = useReducedMotion();
  return (
    <span
      className="cube-pixel-loader"
      data-cube-loader={variant}
      data-size={size}
      aria-hidden="true"
    >
      {Array.from({ length: 9 }, (_, cell) => {
        if (variant === "memory") {
          const track = memoryTracks[memoryTrackByCell[cell]];
          return (
            <motion.span
              key={cell}
              initial={false}
              animate={reducedMotion ? undefined : { opacity: track.opacity }}
              transition={reducedMotion ? undefined : {
                opacity: {
                  duration: 2,
                  times: track.times,
                  ease: track.ease,
                  repeat: Infinity,
                },
              }}
              style={{ opacity: 0.15 }}
            />
          );
        }
        const delay =
          variant === "orbit"
            ? Math.max(0, orbitOrder.indexOf(cell)) * 110
            : ((cell % 3) + Math.abs(Math.floor(cell / 3) - 1)) * 90;
        return (
          <span
            key={cell}
            style={{ "--pixel-delay": `${delay}ms` } as CSSProperties}
          />
        );
      })}
    </span>
  );
}
