import { Button, ListBox, ListBoxItem, Popover, Select, SelectValue } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { CubeIcon } from "../ui/CubeIcon";

export function ScheduledProjectFilter({ projects, value, onChange }: {
  projects: ReadonlyMap<string, string>;
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const all = t("scheduled.allProjects");
  const options = [{ id: "all", name: all }, ...Array.from(projects, ([id, name]) => ({ id, name }))];
  return (
    <Select
      aria-label={t("scheduled.projectFilter")}
      selectedKey={value}
      onSelectionChange={(key) => key != null && onChange(String(key))}
      className="scheduled-project-select"
    >
      <Button className="scheduled-project-filter" data-testid="scheduled-project-filter">
        <span className="scheduled-project-label" title={projects.get(value) ?? all}>
          <SelectValue />
        </span>
        <CubeIcon name="chevron-down" size={14} />
      </Button>
      <Popover className="scheduled-project-popover" placement="bottom end" offset={6} maxHeight={320}>
        <ListBox className="scheduled-project-options" items={options}>
          {({ id, name }) => (
            <ListBoxItem id={id} textValue={name} className="scheduled-project-option">
              <span className="scheduled-project-label" title={name}>{name}</span>
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </Select>
  );
}
