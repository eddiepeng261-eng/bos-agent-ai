import { useId, useState } from "react";
import { Button, ListBox, Select } from "@heroui/react";
import { useTranslation } from "react-i18next";
import type { UiRequestView } from "../../shared/agent";
import { CubeIcon } from "../ui/CubeIcon";

/** Website grants are host approvals, not questions or tool execution grants. */
export function isWebsiteApproval(request: UiRequestView): boolean {
  const choices = request.choices;
  return (
    request.kind === "select" &&
    request.approvalPolicy !== undefined &&
    !request.questions &&
    !request.toolName &&
    !request.toolCallId &&
    Boolean(
      choices?.some((choice) => choice.id === "allow_run") &&
        choices.some((choice) => choice.id === "deny") &&
        choices.every((choice) =>
          ["allow_run", "allow_persist", "deny"].includes(choice.id),
        ),
    )
  );
}

export function WebsiteApprovalCard({
  request,
  pending,
  respond,
}: {
  request: UiRequestView;
  pending: boolean;
  respond: (value: string) => void;
}) {
  const { t } = useTranslation();
  const scopes = request.choices!.filter((choice) => choice.id !== "deny");
  // Retain the existing website default; selecting a scope never submits it.
  const [selected, setSelected] = useState(
    () =>
      scopes.find((choice) => choice.id === "allow_persist")?.id ?? "allow_run",
  );
  const scope = scopes.find((choice) => choice.id === selected) ?? scopes[0];
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsId = useId();
  const target = request.message.split("\n")[0] || request.url || "";
  const label = (choice: typeof scope) =>
    choice.labelKey ? t(choice.labelKey) : choice.label;
  return (
    <div className="website-approval" data-testid="website-approval">
      <div className="website-approval-kind">
        <CubeIcon name="earth" size={16} />
        <span>{t("computerUse.websitePermissionSource")}</span>
      </div>
      <p className="website-approval-title">{t("computerUse.allowTitle")}</p>
      <pre className="website-approval-target">{target}</pre>
      <div className="website-approval-scope-row">
        <span>{t("approval.bar.scope")}</span>
        {scopes.length > 1 ? (
          <Select
            aria-label={t("approval.bar.scope")}
            value={scope.id}
            isDisabled={pending}
            className="website-approval-scope"
            onChange={(value) => {
              if (
                typeof value === "string" &&
                scopes.some((choice) => choice.id === value)
              )
                setSelected(value);
            }}
          >
            <Select.Trigger data-testid="website-approval-scope">
              <Select.Value>{label(scope)}</Select.Value>
              <Select.Indicator>
                <CubeIcon name="chevron-down" size={14} />
              </Select.Indicator>
            </Select.Trigger>
            <Select.Popover
              placement="top end"
              className="website-approval-scope-popover select-scroll-popover"
            >
              <ListBox>
                {scopes.map((choice) => (
                  <ListBox.Item
                    id={choice.id}
                    key={choice.id}
                    textValue={label(choice)}
                  >
                    {label(choice)}
                    <ListBox.ItemIndicator />
                  </ListBox.Item>
                ))}
              </ListBox>
            </Select.Popover>
          </Select>
        ) : (
          <span>{label(scope)}</span>
        )}
      </div>
      <div className="website-approval-actions">
        <Button
          variant="ghost"
          size="sm"
          data-testid="website-approval-details"
          aria-expanded={detailsOpen}
          aria-controls={detailsId}
          onPress={() => setDetailsOpen((open) => !open)}
        >
          {t(
            detailsOpen
              ? "approval.bar.hideDetails"
              : "approval.bar.showDetails",
          )}
        </Button>
        <div className="website-approval-decisions">
          <Button
            variant="secondary"
            size="sm"
            data-testid="website-approval-deny"
            isDisabled={pending}
            onPress={() => respond("deny")}
          >
            {t("approval.deny")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            data-testid="website-approval-allow"
            isDisabled={pending}
            onPress={() => respond(scope.id)}
          >
            {t("approval.allow")}
          </Button>
        </div>
      </div>
      {detailsOpen && (
        <div
          id={detailsId}
          className="website-approval-details"
          data-testid="website-approval-details-content"
        >
          <p>
            {request.i18n?.message
              ? t(request.i18n.message.key, request.i18n.message.params)
              : request.message}
          </p>
          {request.url && request.url !== target && <p>{request.url}</p>}
          <p>{t("computerUse.approvalScope")}</p>
          <p>{t("computerUse.websitePermissionBoundary")}</p>
          {request.workerContext && (
            <p>
              {t("uiRequest.fromWorker", {
                worker: request.workerContext.workerId ?? t("workers.unknown"),
                title: request.workerContext.title,
              })}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
