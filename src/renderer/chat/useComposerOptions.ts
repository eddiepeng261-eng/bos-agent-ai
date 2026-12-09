import { z } from "zod";
import { interactionModeSchema } from "../../shared/agent";
import { executionStrategySchema } from "../../shared/orchestration";
import { permissionTierSchema } from "../../shared/permissions";
import { useUpdateDraft } from "../updates/useUpdateDraft";

export function useComposerOptions() {
  const [interactionModes, setInteractionModes] = useUpdateDraft(
    "work-modes",
    z.record(z.string(), interactionModeSchema),
    {},
  );
  const [executionStrategies, setExecutionStrategies] = useUpdateDraft(
    "work-strategies",
    z.record(z.string(), executionStrategySchema),
    {},
  );
  const [draftPermissionTiers, setDraftPermissionTiers] = useUpdateDraft(
    "work-permissions",
    z.record(z.string(), z.enum(permissionTierSchema)),
    {},
  );
  return {
    interactionModes,
    setInteractionModes,
    executionStrategies,
    setExecutionStrategies,
    draftPermissionTiers,
    setDraftPermissionTiers,
  };
}
