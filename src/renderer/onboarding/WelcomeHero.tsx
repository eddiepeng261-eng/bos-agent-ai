import { useLayoutEffect, useRef } from "react";
import { gsap } from "gsap/dist/gsap";
import type {} from "gsap";
import { SplitText } from "gsap/dist/SplitText";
import type {} from "gsap/SplitText";
import GradientText from "../ui/react-bits/GradientText";
import { useStartupReducedMotion } from "./StartupStage";

gsap.registerPlugin(SplitText);

/** React Bits SplitText adapted to a single, bounded welcome timeline. */
export function WelcomeHero({
  copy,
}: {
  copy: { titleStart: string; titleEnd: string; subtitle: string };
}) {
  const scene = useRef<HTMLDivElement>(null);
  const reduced = useStartupReducedMotion();
  useLayoutEffect(() => {
    const root = scene.current;
    if (!root || reduced) return;
    let cancelled = false;
    let context: gsap.Context | undefined;
    const splits: SplitText[] = [];
    const enter = () => {
      if (cancelled) return;
      context = gsap.context(() => {
        const prefix = SplitText.create(
          root.querySelector("[data-hero-prefix]")!,
          { type: "chars", smartWrap: true, charsClass: "welcome-title-char" },
        );
        const emphasis = SplitText.create(
          root.querySelector("[data-hero-emphasis]")!,
          {
            type: "chars",
            smartWrap: true,
            charsClass: "welcome-emphasis-char",
          },
        );
        const description = SplitText.create(
          root.querySelector("[data-hero-description]")!,
          {
            type: "words,chars",
            smartWrap: true,
            charsClass: "welcome-description-char",
          },
        );
        // The three phrases sit at one rank, so the whole title shares one
        // gradient coordinate system; transformed glyphs need their own clip.
        const titleRect = root
          .querySelector(".gradient-text__content")!
          .getBoundingClientRect();
        const title = [...prefix.chars, ...emphasis.chars];
        title.forEach((char) => {
          if (!(char instanceof HTMLElement)) return;
          char.style.setProperty(
            "--welcome-gradient-width",
            `${titleRect.width}px`,
          );
          char.style.setProperty(
            "--welcome-gradient-x",
            `${titleRect.left - char.getBoundingClientRect().left}px`,
          );
        });
        splits.push(prefix, emphasis, description);
        const timeline = gsap.timeline({ defaults: { ease: "power3.out" } });
        timeline
          .fromTo(
            "[data-hero-logo]",
            { opacity: 0, y: 10, scale: 0.96 },
            { opacity: 1, y: 0, scale: 1, duration: 0.38 },
            0,
          )
          .fromTo(
            title,
            { opacity: 0, y: 16 },
            { opacity: 1, y: 0, duration: 0.42, stagger: { amount: 0.22 } },
            0.18,
          )
          .fromTo(
            description.chars,
            { opacity: 0, y: 8 },
            { opacity: 1, y: 0, duration: 0.32, stagger: { amount: 0.16 } },
            0.54,
          );
      }, root);
    };
    if (document.fonts.status === "loaded") enter();
    else void document.fonts.ready.then(enter);
    return () => {
      cancelled = true;
      context?.revert();
      splits.forEach((split) => split.revert());
    };
  }, [reduced]);

  return (
    <div
      ref={scene}
      className="flex flex-col items-center gap-[45px]"
      data-testid="welcome-hero-scene"
    >
      <img
        data-hero-logo
        src="./assets/startup-mark.png"
        width="80"
        height="80"
        alt=""
        className="welcome-logo shrink-0 rounded-[22.5%]"
        aria-hidden="true"
      />
      <div className="flex flex-col items-center gap-5">
        <h1
          className="m-0 text-[32px] leading-[40px] font-semibold tracking-[-0.06em]"
          aria-label={`${copy.titleStart} ${copy.titleEnd}`}
        >
          <GradientText
            colors={["#10b981", "#06b6d4", "#2563eb", "#7c3aed", "#9333ea"]}
            animationSpeed={3.5}
            scale={2}
            direction="horizontal"
            yoyo={true}
            glow={0}
          >
            <span data-hero-prefix aria-hidden="true">
              {copy.titleStart}
            </span>{" "}
            <span data-hero-emphasis aria-hidden="true">
              {copy.titleEnd}
            </span>
          </GradientText>
        </h1>
        <p
          className="m-0 text-[15px] leading-[19px] text-muted"
          aria-label={copy.subtitle}
        >
          <span data-hero-description aria-hidden="true">
            {copy.subtitle}
          </span>
        </p>
      </div>
    </div>
  );
}
