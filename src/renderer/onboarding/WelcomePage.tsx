import { useTranslation } from "react-i18next";
import appPackage from "../../../package.json";
import { ArrowRight } from "lucide-react";
import { btnPrimary } from "../ui";
import { WelcomeHero } from "./WelcomeHero";
import type { ReactNode } from "react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { useStartupReducedMotion } from "./StartupStage";

export function WelcomeFrame({
  copy,
  version,
  children,
  loading = false,
}: {
  copy: { titleStart: string; titleEnd: string; subtitle: string };
  version: string;
  children: ReactNode;
  loading?: boolean;
}) {
  const reduced = useStartupReducedMotion();

  return (
    <main
      className="relative h-screen w-full overflow-hidden welcome-frame bg-background text-foreground"
      aria-busy={loading || undefined}
      data-testid="first-launch-welcome"
    >
      <span className="no-drag absolute top-[19px] right-6 z-10 text-xs leading-[18px] text-muted select-none">
        {version}
      </span>
      {/* 左下方淡绿色柔光光斑 (无限呼吸浮动动画) */}
      <div
        className="ambient-glow-green pointer-events-none absolute top-[calc(46%_+_30px)] left-[calc(50%_-_140px)] h-[340px] w-[440px]"
        style={{
          background:
            "radial-gradient(ellipse at center, var(--welcome-glow-green), transparent 70%)",
        }}
        aria-hidden="true"
      />
      {/* 右上方淡紫色柔光光斑 (无限呼吸浮动动画) */}
      <div
        className="ambient-glow-purple pointer-events-none absolute top-[calc(46%_-_60px)] left-[calc(50%_+_140px)] h-[360px] w-[460px]"
        style={{
          background:
            "radial-gradient(ellipse at center, var(--welcome-glow-purple), transparent 70%)",
        }}
        aria-hidden="true"
      />

      <div className="absolute top-[46%] left-1/2 w-full max-w-[526px] -translate-x-1/2 -translate-y-1/2 px-4 text-center">
        <motion.div
          className="flex flex-col items-center gap-[45px]"
          data-welcome-part="hero"
          exit="exit"
          variants={{
            exit: {
              opacity: 0,
              y: reduced ? 0 : -18,
              scale: reduced ? 1 : 0.985,
              filter: reduced ? "none" : "blur(3px)",
              transition: {
                duration: reduced ? 0.1 : 0.28,
                ease: [0.4, 0, 1, 1],
              },
            },
          }}
        >
          <WelcomeHero
            key={`${copy.titleStart}/${copy.titleEnd}/${copy.subtitle}`}
            copy={copy}
          />
        </motion.div>
      </div>

      <motion.div
        className="absolute right-6 bottom-[35px] left-6 flex flex-col items-center gap-4 text-center"
        data-welcome-part="actions"
        exit="exit"
        variants={{
          exit: {
            opacity: 0,
            y: reduced ? 0 : 6,
            transition: {
              duration: reduced ? 0.08 : 0.16,
              ease: [0.4, 0, 1, 1],
            },
          },
        }}
      >
        {children}
      </motion.div>
    </main>
  );
}

function WelcomeBottomPanel({ children }: { children: ReactNode }) {
  const present = useIsPresent();
  const reduced = useStartupReducedMotion();
  return (
    <motion.div
      className="absolute inset-0 flex flex-col items-center gap-4"
      inert={!present}
      aria-hidden={!present || undefined}
      initial={{ opacity: 0, y: reduced ? 0 : 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: reduced ? 0 : -3 }}
      transition={{ duration: reduced ? 0.1 : 0.18 }}
    >
      {children}
    </motion.div>
  );
}

export function WelcomePage({
  onStart,
  disabled = false,
  startup,
}: {
  onStart: () => void;
  disabled?: boolean;
  startup?: ReactNode;
}) {
  const { t } = useTranslation();
  const reduced = useStartupReducedMotion();
  return (
    <WelcomeFrame
      copy={{
        titleStart: t("app.startup.titleStart"),
        titleEnd: t("app.startup.titleEnd"),
        subtitle: t("app.startup.subtitle"),
      }}
      version={`v${appPackage.version}`}
      loading={Boolean(startup)}
    >
      <div className="relative min-h-[71px] w-full">
        <AnimatePresence initial={false}>
          <WelcomeBottomPanel key={startup ? "checking" : "ready"}>
            {startup ?? (
              <>
                <motion.button
                  type="button"
                  whileTap={disabled || reduced ? undefined : { scale: 0.985 }}
                  data-testid="welcome-start"
                  className={`${btnPrimary} h-10 w-full max-w-[438px] justify-center rounded-lg px-4 text-[15px] cursor-pointer enabled:cursor-pointer disabled:cursor-not-allowed!`}
                  onClick={onStart}
                  disabled={disabled}
                >
                  <span>{t("onboarding.welcome.start")}</span>
                  <ArrowRight size={18} strokeWidth={1.8} aria-hidden="true" />
                </motion.button>
                <p className="m-0 text-xs leading-[15px] text-muted">
                  {t("onboarding.welcome.localNote")}
                </p>
              </>
            )}
          </WelcomeBottomPanel>
        </AnimatePresence>
      </div>
    </WelcomeFrame>
  );
}
