import { createContext, useContext } from "react";
import { Button, Tooltip } from "@heroui/react";
import { CubeIcon } from "../ui/CubeIcon";
import { MessageSquareWarning } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { DoctorObjectSource } from "../../shared/doctor";
import { useOptionalDoctor } from "./context";

export const DoctorFeedbackSession = createContext<string | undefined>(
  undefined,
);
export function DoctorFeedbackButton({
  sessionId: explicitSession,
  sources,
  compact = false,
  icon = "legacy",
  showLabel = false,
  className = "",
  excludeFromTabOrder,
}: {
  sessionId?: string;
  sources: readonly DoctorObjectSource[];
  compact?: boolean;
  icon?: "legacy" | "cube";
  showLabel?: boolean;
  className?: string;
  excludeFromTabOrder?: boolean;
}) {
  const doctor = useOptionalDoctor();
  const inheritedSession = useContext(DoctorFeedbackSession);
  const sessionId = explicitSession ?? inheritedSession;
  const { t } = useTranslation();
  if (!doctor || !sessionId || !sources.length) return null;
  const limited =
    sources.length > 8 ||
    sources.some((source) => source.references.length > 32);
  const label = t(limited ? "doctor.feedbackSession" : "doctor.feedbackHere");
  // Match message actions so late diagnostic references cannot increase row height.
  return (
    <Tooltip delay={0}>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={[
          className,
          compact
            ? showLabel
              ? "conversation-feedback-action h-8 min-h-0 min-w-0 gap-1 rounded-full px-2 text-xs"
              : "size-5 min-h-0 min-w-0 rounded p-0.5 leading-none [&>svg]:size-3.5"
            : undefined,
        ]
          .filter(Boolean)
          .join(" ")}
        aria-label={label}
        excludeFromTabOrder={excludeFromTabOrder}
        onPress={() =>
          void doctor.markHere({
            kind: "session",
            sessionId,
            ...(limited ? { sourceLimited: true } : { objects: sources }),
          })
        }
        onClick={(event) => event.stopPropagation()}
        data-testid="doctor-feedback-here"
      >
        {icon === "cube" ? (
          <CubeIcon name="flag" size={16} />
        ) : (
          <>
            <MessageSquareWarning
              className="doctor-feedback-legacy-icon"
              size={14}
              aria-hidden="true"
            />
            <CubeIcon className="doctor-feedback-cube-icon hidden" name="flag" size={16} />
          </>
        )}
        {(!compact || showLabel) &&
          (compact ? t("doctor.feedbackShort") : label)}
      </Button>
      <Tooltip.Content placement="top">{label}</Tooltip.Content>
    </Tooltip>
  );
}
/** Aggregate real source references, never React/DOM keys or synthetic stream IDs. */
export function doctorFeedbackSources(
  parts: readonly {
    readonly type: string;
    readonly diagnosticSource?: DoctorObjectSource;
  }[],
): readonly DoctorObjectSource[] {
  const groups = new Map<
    string,
    {
      kind: DoctorObjectSource["kind"];
      source: DoctorObjectSource["source"];
      references: string[];
      diagnosticRefs: string[];
      complete: boolean;
    }
  >();
  for (const part of parts) {
    const source = part.diagnosticSource;
    if (!source) continue;
    const key = `${source.kind}:${source.source}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        kind: source.kind,
        source: source.source,
        references: [],
        diagnosticRefs: [],
        complete: true,
      };
      groups.set(key, group);
    }
    for (const [index, id] of source.references.entries()) {
      if (group.references.includes(id)) continue;
      group.references.push(id);
      const ref = source.diagnosticRefs?.[index];
      if (ref) group.diagnosticRefs.push(ref);
      else group.complete = false;
    }
  }
  return [...groups.values()].map((group) => ({
    kind: group.kind,
    source: group.source,
    references: group.references,
    ...(group.complete ? { diagnosticRefs: group.diagnosticRefs } : {}),
  }));
}
