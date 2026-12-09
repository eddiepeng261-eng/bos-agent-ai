import { createContext, useContext, useId, type ReactNode } from "react";
import { ListBox, Modal, Select } from "@heroui/react";
import { CubeIcon } from "../../ui/CubeIcon";
import {
  Check,
  Languages,
  Monitor,
  Sun,
  Moon,
  Folder,
  ShieldCheck,
  ExternalLink,
  ListChecks,
  type LucideIcon,
} from "lucide-react";

const optionIcons: Record<string, LucideIcon> = {
  "zh-CN": Languages,
  "en-US": Languages,
  "ja-JP": Languages,
  system: Monitor,
  light: Sun,
  dark: Moon,
  recent: Folder,
  request: ShieldCheck,
  automatic: ShieldCheck,
  browser: ExternalLink,
  workspace: Monitor,
};

export function SettingsNavIcon({ name }: { name: string }) {
  return (
    <span
      aria-hidden="true"
      className="settings-nav-icon"
      style={{ maskImage: `url(./assets/settings-v2/${name}.svg)` }}
    />
  );
}

export function SettingsPageHeader({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <header className="settings-intro">
      <div className="settings-title-row">
        <h1 data-testid="settings-category-title">{title}</h1>
        {action}
      </div>
      <p>{description}</p>
    </header>
  );
}

export function SettingsSection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="settings-section" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      <div className="settings-group">{children}</div>
    </section>
  );
}

export function SettingsSearch({
  label,
  value,
  onChange,
  placeholder = label,
  clearLabel,
  testId,
  className = "",
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  clearLabel?: string;
  testId?: string;
  className?: string;
}) {
  return (
    <label className={`settings-search ${className}`.trim()}>
      <CubeIcon name="magnifier" size={16} />
      <input
        type="search"
        aria-label={label}
        placeholder={placeholder}
        value={value}
        data-testid={testId}
        onChange={(event) => onChange(event.target.value)}
      />
      {value && clearLabel && (
        <button
          type="button"
          className="settings-search-clear"
          aria-label={clearLabel}
          onClick={() => onChange("")}
        >
          <CubeIcon name="xmark" size={14} />
        </button>
      )}
    </label>
  );
}
const SettingsRowDescriptionContext = createContext<string | undefined>(
  undefined,
);
export function SettingsRow({
  label,
  description,
  children,
  id,
}: {
  label: string;
  description?: string;
  children: ReactNode;
  id?: string;
}) {
  const generated = useId();
  const labelId = id ?? generated;
  const descriptionId = description ? `${labelId}-description` : undefined;
  return (
    <div className="settings-row">
      <div className="settings-row-copy">
        <div id={labelId} className="settings-row-label">
          {label}
        </div>
        {description && <p id={descriptionId}>{description}</p>}
      </div>
      <SettingsRowDescriptionContext.Provider value={descriptionId}>
        <div className="settings-row-control">{children}</div>
      </SettingsRowDescriptionContext.Provider>
    </div>
  );
}
export function SettingsSwitch({
  label,
  checked,
  disabled,
  onChange,
  testId,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange?: (checked: boolean) => void;
  testId?: string;
}) {
  const describedBy = useContext(SettingsRowDescriptionContext);
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-describedby={describedBy}
      aria-checked={checked}
      disabled={disabled || !onChange}
      data-testid={testId}
      className="settings-switch enabled:cursor-pointer disabled:cursor-not-allowed!"
      onClick={() => onChange?.(!checked)}
    >
      <span />
    </button>
  );
}
export type SettingsOption = {
  id: string;
  label: string;
  description?: string;
  disabled?: boolean;
};
export function SettingsSelect({
  label,
  value,
  options,
  compact = false,
  disabled,
  showIcons = true,
  onChange,
  testId,
}: {
  label: string;
  value: string;
  options: readonly SettingsOption[];
  compact?: boolean;
  disabled?: boolean;
  showIcons?: boolean;
  onChange: (value: string) => void;
  testId?: string;
}) {
  const describedBy = useContext(SettingsRowDescriptionContext);
  const compactClass = compact ? " settings-select-compact" : "";
  return (
    <Select
      aria-label={label}
      aria-describedby={describedBy}
      value={value}
      isDisabled={disabled}
      className={`settings-select${compactClass}`}
      onChange={(key) => {
        if (typeof key === "string") onChange(key);
      }}
    >
      <Select.Trigger
        data-testid={testId}
        className="disabled:cursor-not-allowed! disabled:pointer-events-auto! aria-disabled:cursor-not-allowed! aria-disabled:pointer-events-auto! data-[disabled=true]:cursor-not-allowed! data-[disabled=true]:pointer-events-auto!"
      >
        <Select.Value>
          {options.find((option) => option.id === value)?.label}
        </Select.Value>
        <Select.Indicator>
          <CubeIcon name="chevron-down" size={16} />
        </Select.Indicator>
      </Select.Trigger>
      <Select.Popover
        className={`settings-select-popover select-scroll-popover${compactClass}`}
        placement={compact ? "bottom end" : undefined}
        offset={compact ? 4 : undefined}
      >
        <ListBox>
          {options.map((option) => {
            const Icon =
              optionIcons[option.id] ??
              (option.id.startsWith("named:") ||
              option.id.startsWith("directory:")
                ? Folder
                : ListChecks);
            return (
              <ListBox.Item
                key={option.id}
                id={option.id}
                textValue={option.label}
                isDisabled={option.disabled}
                className="disabled:cursor-not-allowed! disabled:pointer-events-auto! aria-disabled:cursor-not-allowed! aria-disabled:pointer-events-auto! data-[disabled=true]:cursor-not-allowed! data-[disabled=true]:pointer-events-auto!"
              >
                {showIcons && (
                  <Icon
                    size={18}
                    aria-hidden="true"
                    className="settings-option-icon"
                  />
                )}
                <div className="settings-option-copy">
                  <span>{option.label}</span>
                  {option.description && (
                    <span className="settings-option-description">
                      {option.description}
                    </span>
                  )}
                </div>
                <ListBox.ItemIndicator>
                  <span className="settings-option-indicator">
                    <Check size={12} />
                  </span>
                </ListBox.ItemIndicator>
              </ListBox.Item>
            );
          })}
        </ListBox>
      </Select.Popover>
    </Select>
  );
}
export function SettingsStatus({
  pending,
  error,
  pendingLabel,
}: {
  pending: boolean;
  error: string;
  pendingLabel: string;
}) {
  return (
    <div className="settings-status" aria-live="polite">
      {error ? (
        <p role="alert" className="text-danger">
          {error}
        </p>
      ) : pending ? (
        <p role="status">{pendingLabel}</p>
      ) : null}
    </div>
  );
}
export function SettingsConfirmDialog({
  open,
  title,
  children,
  cancelLabel,
  confirmLabel,
  pending,
  error,
  dangerous,
  onCancel,
  onConfirm,
  testId,
  confirmTestId,
  confirmDisabled,
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  cancelLabel: string;
  confirmLabel: string;
  pending?: boolean;
  error?: string;
  dangerous?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  testId?: string;
  confirmTestId?: string;
  confirmDisabled?: boolean;
}) {
  return (
    <Modal.Root
      isOpen={open}
      onOpenChange={(next) => {
        if (!next && !pending) onCancel();
      }}
    >
      <Modal.Backdrop
        isDismissable={!pending}
        isKeyboardDismissDisabled={pending}
      >
        <Modal.Container size="sm">
          <Modal.Dialog
            className="settings-confirm-dialog"
            data-testid={testId}
          >
            <Modal.Header>
              <Modal.Heading>{title}</Modal.Heading>
              <button
                type="button"
                className="settings-dialog-close cube-close-button enabled:cursor-pointer disabled:cursor-not-allowed!"
                aria-label={cancelLabel}
                disabled={pending}
                onClick={onCancel}
              >
                <CubeIcon name="xmark" size={16} />
              </button>
            </Modal.Header>
            <Modal.Body>
              {children}
              {error && (
                <p role="alert" className="text-danger">
                  {error}
                </p>
              )}
            </Modal.Body>
            <Modal.Footer>
              <button
                type="button"
                autoFocus
                className="btn enabled:cursor-pointer disabled:cursor-not-allowed!"
                disabled={pending}
                onClick={onCancel}
              >
                {cancelLabel}
              </button>
              <button
                type="button"
                className={`${dangerous ? "btn btn-danger" : "btn btn-primary"} enabled:cursor-pointer disabled:cursor-not-allowed!`}
                disabled={pending || confirmDisabled}
                data-testid={confirmTestId}
                onClick={onConfirm}
              >
                {confirmLabel}
              </button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal.Root>
  );
}

/** Shared empty treatment for settings collections, with an optional next action. */
export function SettingsEmptyState({
  icon,
  title,
  description,
  children,
  testId,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  children?: ReactNode;
  testId?: string;
}) {
  return (
    <div className="settings-empty-state" data-testid={testId}>
      <div aria-hidden="true" className="settings-empty-icon">
        {icon}
      </div>
      <h3>{title}</h3>
      {description && <p>{description}</p>}
      {children}
    </div>
  );
}
