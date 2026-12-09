import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { ScheduledError } from "../../shared/scheduled";

export type ScheduledFields = ScheduledError["fields"];

/**
 * Field error that grows and shrinks instead of jumping. `gap` is the parent's
 * flex gap, cancelled by a negative top margin so a collapsed error leaves no
 * space behind. Reduced motion mounts and removes it without any transition.
 */
export function ScheduledFieldError({
  shown,
  name,
  gap,
  t,
}: {
  shown: ScheduledFields;
  name: keyof ScheduledFields;
  gap: number;
  t: (key: string, options?: Record<string, unknown>) => string;
}) {
  const reduce = useReducedMotion(),
    closed = { height: 0, opacity: 0, marginTop: -gap };
  return (
    <AnimatePresence initial={false}>
      {shown[name] && (
        <motion.span
          id={`scheduled-error-${name}`}
          role="alert"
          className="block overflow-hidden text-xs text-status-danger"
          initial={reduce ? false : closed}
          animate={{ height: "auto", opacity: 1, marginTop: 0 }}
          exit={reduce ? undefined : closed}
          transition={{ duration: 0.18, ease: "easeOut" }}
        >
          {t(`scheduled.fieldErrors.${shown[name]}`)}
        </motion.span>
      )}
    </AnimatePresence>
  );
}

export function scheduledFieldProps(
  shown: ScheduledFields,
  key: keyof ScheduledFields,
) {
  return {
    "aria-invalid": !!shown[key],
    "aria-describedby": shown[key] ? `scheduled-error-${key}` : undefined,
  };
}

export function scheduledFieldStyle(
  shown: ScheduledFields,
  key: keyof ScheduledFields,
) {
  return shown[key]
    ? { borderColor: "var(--status-danger)", transition: "none" }
    : undefined;
}
