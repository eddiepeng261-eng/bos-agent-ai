import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown, History } from "lucide-react";
import { Dropdown } from "@heroui/react";
import type { TurnHistoryRun } from "../../shared/review";

const triggerClass =
  "inline-flex h-7 max-w-[190px] cursor-pointer items-center gap-1 rounded-md border-0 bg-transparent px-1.5 text-[11.5px] font-medium text-muted enabled:hover:bg-overlay enabled:hover:text-foreground disabled:cursor-not-allowed!";

const itemTextClass = "text-[11px] leading-4 text-muted";
const itemPromptClass = "mt-0.5 max-w-[220px] truncate text-[12px] leading-4 text-foreground";

/** 只读历史轮次切换器：菜单按最新在前列出各轮，选中态仅由 viewingRunId 驱动。 */
export function TurnHistorySwitcher({
  runs,
  value,
  onChange,
  loading,
}: {
  runs: TurnHistoryRun[];
  value: string | null;
  onChange: (runId: string | null) => void;
  loading: boolean;
}) {
  const { t, i18n } = useTranslation();
  const format = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }),
    [i18n.language],
  );
  const selected = value ? runs.find((run) => run.runId === value) : null;
  const selectedTime = selected?.startedAt ?? selected?.updatedAt ?? null;
  const label = selectedTime
    ? format.format(new Date(selectedTime))
    : t("reviewCopy.turnLatest");
  return (
    <Dropdown>
      <Dropdown.Trigger
        className={triggerClass}
        aria-label={t("reviewCopy.turnHistoryLabel")}
        isDisabled={loading}
      >
        <History size={13} aria-hidden />
        <span className="min-w-0 truncate">{label}</span>
        <ChevronDown size={13} aria-hidden />
      </Dropdown.Trigger>
      <Dropdown.Popover placement="bottom end">
        <Dropdown.Menu
          aria-label={t("reviewCopy.turnHistoryLabel")}
          onAction={(key) => onChange(key === "latest" ? null : String(key))}
        >
          <Dropdown.Item id="latest" textValue={t("reviewCopy.turnLatest")}>
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              <span className="flex-1 truncate text-[12px] leading-4 text-foreground">
                {t("reviewCopy.turnLatest")}
              </span>
              {value === null && <Check size={13} aria-hidden className="text-success" />}
            </span>
          </Dropdown.Item>
          {runs.map((run) => {
            const time = run.startedAt ?? run.updatedAt ?? null;
            return (
              <Dropdown.Item
                key={run.runId}
                id={run.runId}
                textValue={run.firstPrompt ?? t("reviewCopy.turnHistoryLabel")}
              >
                <span className="flex min-w-0 flex-1 items-start gap-1.5">
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className={itemTextClass}>
                      {time ? format.format(new Date(time)) : ""}
                      {time ? " · " : ""}
                      {t("reviewCopy.turnHistoryFileCount", {
                        count: run.fileCount,
                      })}
                    </span>
                    {run.firstPrompt && (
                      <span className={itemPromptClass}>{run.firstPrompt}</span>
                    )}
                  </span>
                  {value === run.runId && (
                    <Check size={13} aria-hidden className="mt-0.5 shrink-0 text-success" />
                  )}
                </span>
              </Dropdown.Item>
            );
          })}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}
