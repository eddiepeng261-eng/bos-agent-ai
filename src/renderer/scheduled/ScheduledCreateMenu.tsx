import {
  Button,
  Menu,
  MenuItem,
  MenuTrigger,
  Popover,
} from "react-aria-components";
import { useTranslation } from "react-i18next";
import { CubeIcon } from "../ui/CubeIcon";
import { btnPrimary } from "../ui";

/** Creation is an explicit choice. Opening the menu never creates or runs a task. */
export function ScheduledCreateMenu({
  onAgent,
  onManual,
  empty = false,
}: {
  onAgent: () => void;
  onManual: () => void;
  empty?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <MenuTrigger>
      <Button
        data-testid={empty ? "scheduled-empty-create" : "scheduled-new"}
        className={`${btnPrimary} scheduled-new-task-button`}
      >
        {!empty && <CubeIcon name="plus" size={16} />}
        <span>
          {t(empty ? "scheduled.createAction" : "scheduledCreation.create")}
        </span>
      </Button>
      <Popover
        placement="bottom end"
        offset={8}
        className="scheduled-create-popover"
      >
        <Menu
          data-testid="scheduled-create-menu"
          aria-label={t("scheduledCreation.create")}
          onAction={(key) => (key === "agent" ? onAgent() : onManual())}
        >
          <MenuItem id="agent" data-testid="scheduled-create-agent">
            {t("scheduledCreation.withAgent")}
          </MenuItem>
          <MenuItem id="manual" data-testid="scheduled-create-manual">
            {t("scheduledCreation.manually")}
          </MenuItem>
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}
