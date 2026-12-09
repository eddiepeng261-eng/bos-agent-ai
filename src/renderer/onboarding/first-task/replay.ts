import { clearRestoredUpdateDraft } from "../../updates/recovery";
import { pathForOnboarding } from "../../router";
import type { OnboardingState } from "../../../shared/workspace";

/** Replay changes onboarding/navigation only; existing work and credentials stay owned by their stores. */
export async function replayFirstTaskGuide(
  {
    startDraft,
    save,
    showWork,
    navigate,
  }: {
    startDraft: () => Promise<void>;
    save: (patch: Partial<OnboardingState>) => Promise<void>;
    showWork: () => void;
    navigate: (path: string) => void;
  },
  fromWelcome = false,
) {
  await startDraft();
  await save(
    fromWelcome
      ? { completed: false, step: "welcome", firstTaskReplay: true }
      : { firstTaskReplay: true },
  );
  clearRestoredUpdateDraft("first-task-request-confirmed");
  showWork();
  navigate(fromWelcome ? pathForOnboarding("welcome") : "/");
}
