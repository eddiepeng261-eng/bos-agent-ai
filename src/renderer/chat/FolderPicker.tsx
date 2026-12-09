import { SearchField } from "@heroui/react";
import { projectName } from "../../shared/workspace";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { createPortal } from "react-dom";
import { ProjectFlowIcon } from "../projects/ProjectFlowIcon";
import { CubeIcon } from "../ui/CubeIcon";

function isComposingKey(event: KeyboardEvent) {
  return event.isComposing || event.keyCode === 229;
}

/** 输入框上方的项目选择器（codex 式）：胶囊按钮显示当前绑定，点击弹出
 * 项目列表（搜索、勾选当前项、新建项目）；点击外部或按 Esc 关闭。 */
export function FolderPicker({
  projects,
  currentKey,
  systemWorkspace,
  cwd,
  disabled,
  emptyLabel,
  onSelect,
  onCreate,
  onCreateFromFolder,
}: {
  projects: {
    key: string;
    name: string;
    cwd: string | null;
    projectId: string | null;
  }[];
  currentKey: string | null;
  systemWorkspace: boolean;
  cwd: string | null;
  disabled?: boolean;
  emptyLabel?: string;
  onSelect: (target: { cwd: string | null; projectId: string | null }) => void;
  /** 打开新建项目弹窗（名称 + 可选源文件夹），创建后由调用方切绑。 */
  onCreate: () => void;
  onCreateFromFolder: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [keyboardNavigation, setKeyboardNavigation] = useState(false);
  const [keyboardFocusIndex, setKeyboardFocusIndex] = useState(-1);
  // Close the existing local overlay as soon as its binding permission changes.
  // Adjust this component during render so a disabled menu never commits.
  if (disabled && open) setOpen(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [position, setPosition] = useState({ left: 8, top: 8 });
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Node;
      if (wrapRef.current?.contains(target) || popRef.current?.contains(target))
        return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isComposingKey(event)) {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const label = composerFolderLabel(
    cwd,
    systemWorkspace,
    projects,
    currentKey,
    t,
  );
  const needle = query.trim().toLowerCase();
  const filtered =
    needle.length === 0
      ? projects
      : projects.filter((project) =>
          project.name.toLowerCase().includes(needle),
        );
  const pick = (project: { cwd: string | null; projectId: string | null }) => {
    if (disabled) return;
    setOpen(false);
    triggerRef.current?.focus();
    onSelect({ cwd: project.cwd, projectId: project.projectId });
  };
  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      const anchor = wrapRef.current?.getBoundingClientRect();
      const panel = popRef.current?.getBoundingClientRect();
      if (!anchor || !panel) return;
      const above = anchor.top - panel.height - 8;
      const below = anchor.bottom + 8;
      const viewportBottom = window.innerHeight - panel.height - 8;
      const preferredTop = above >= 8 || below > viewportBottom ? above : below;
      setPosition({
        left: Math.max(
          8,
          Math.min(anchor.left, window.innerWidth - panel.width - 8),
        ),
        top: Math.max(8, Math.min(preferredTop, viewportBottom)),
      });
    };
    update();
    const observer = new ResizeObserver(update);
    if (popRef.current) observer.observe(popRef.current);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open]);
  return (
    <div className="relative min-w-0" ref={wrapRef}>
      <div className="group relative inline-flex min-w-0 max-w-full items-center">
        <button
          ref={triggerRef}
          type="button"
          className={`composer-folder-trigger inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-md bg-transparent px-1.5 py-1 text-[12.5px] font-medium text-foreground transition-colors duration-150 enabled:group-hover:bg-default-hover disabled:cursor-not-allowed! disabled:group-hover:bg-transparent enabled:cursor-pointer${cwd && !disabled ? " composer-folder-trigger-clearable" : ""}`}
          onClick={() => {
            if (!open) {
              setQuery("");
              setKeyboardFocusIndex(-1);
            }
            setOpen((value) => !value);
          }}
          disabled={disabled}
          aria-haspopup="dialog"
          aria-expanded={open}
          title={
            systemWorkspace
              ? t("chat.composer.publicFolderTitle")
              : t("chat.composer.pickFolderTitle")
          }
        >
          <CubeIcon name="folder" size={18} />
          <span className="truncate">
            {!cwd && !currentKey && !systemWorkspace && emptyLabel
              ? emptyLabel
              : label}
          </span>
          {!disabled && !emptyLabel && (
            <CubeIcon
              name="chevron-down"
              size={12}
              className={open ? "rotate-180 shrink-0" : "shrink-0"}
              aria-hidden="true"
            />
          )}
        </button>
        {cwd && !disabled && (
          <button
            type="button"
            className="composer-clear-folder absolute -right-1 -top-1.5 z-10 flex h-4 w-4 cursor-pointer items-center justify-center rounded-full border border-border bg-overlay text-muted opacity-0 shadow-sm transition-colors duration-150 pointer-events-none hover:bg-default-hover hover:text-foreground group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100"
            onMouseDown={(event) => {
              if (event.button !== 0) return;
              // 按下即清除。按钮有一部分在名称胶囊外面，松手时若落到
              // 名称按钮上，click 不会再发到这个按钮。
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
              onSelect({ cwd: null, projectId: null });
            }}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              // 键盘激活没有鼠标按下，detail 为 0。鼠标点击若仍然冒出来，
              // 上面已经清过，这里不再清第二次。
              if (event.detail !== 0) return;
              setOpen(false);
              triggerRef.current?.focus();
              onSelect({ cwd: null, projectId: null });
            }}
            aria-label={t("chat.composer.clearFolderTitle")}
            title={t("chat.composer.clearFolderTitle")}
          >
            <img
              src="assets/workspace/composerFolderClear.svg"
              width={14}
              height={14}
              alt=""
              aria-hidden="true"
            />
          </button>
        )}
      </div>
      {open &&
        !disabled &&
        createPortal(
          <div
            ref={popRef}
            className="project-picker"
            data-keyboard-navigation={keyboardNavigation}
            onPointerDown={() => setKeyboardNavigation(false)}
            role="dialog"
            aria-label={t("chat.composer.searchProject")}
            style={position}
            onKeyDownCapture={(event) => {
              if (event.target !== searchRef.current) return;
              if (isComposingKey(event.nativeEvent)) {
                // Keep the browser's IME handling, but bypass picker shortcuts.
                event.stopPropagation();
                return;
              }
              if (event.key !== "Enter") return;
              event.preventDefault();
              event.stopPropagation();
              const match = filtered.length === 1 ? filtered[0] : undefined;
              if (!event.repeat && needle && match) pick(match);
            }}
            onKeyDown={(event) => {
              if (event.key === "Tab") {
                setKeyboardNavigation(true);
                setKeyboardFocusIndex(-1);
              }
              if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key))
                return;
              if (
                event.target === searchRef.current &&
                ["Home", "End"].includes(event.key)
              )
                return;
              const rows = [
                ...(popRef.current?.querySelectorAll<HTMLButtonElement>(
                  ".project-picker-row",
                ) ?? []),
              ];
              if (!rows.length) return;
              event.preventDefault();
              setKeyboardNavigation(true);
              const current = rows.indexOf(
                document.activeElement as HTMLButtonElement,
              );
              const firstMatch = needle && event.target === searchRef.current
                ? rows.findIndex((row) => row.getAttribute("role") === "menuitemradio")
                : -1;
              const next =
                event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? rows.length - 1
                    : current < 0
                      ? event.key === "ArrowUp"
                        ? rows.length - 1
                        : Math.max(firstMatch, 0)
                      : (current +
                          (event.key === "ArrowUp" ? -1 : 1) +
                          rows.length) %
                        rows.length;
              setKeyboardFocusIndex(next);
              rows[next]?.focus();
            }}
          >
            <SearchField
              className="project-picker-search"
              aria-label={t("chat.composer.searchProject")}
              value={query}
              onChange={(value) => {
                setQuery(value);
                setKeyboardFocusIndex(-1);
              }}
            >
              <SearchField.Group className="project-picker-search-group">
                <ProjectFlowIcon name="search" />
                <SearchField.Input
                  ref={searchRef}
                  autoFocus
                  placeholder={t("chat.composer.searchProject")}
                />
                {query && (
                  <SearchField.ClearButton
                    className="project-picker-clear"
                    aria-label={t("skills.clearSearch")}
                  >
                    <ProjectFlowIcon name="search-clear" />
                  </SearchField.ClearButton>
                )}
              </SearchField.Group>
            </SearchField>
            <div className="project-picker-separator" role="separator" />
            <div className="project-picker-actions">
              <button
                type="button"
                className="project-picker-row project-picker-new"
                data-keyboard-focus={
                  keyboardNavigation && keyboardFocusIndex === 0
                }
                onClick={() => {
                  if (disabled) return;
                  setOpen(false);
                  triggerRef.current?.focus();
                  onCreate();
                }}
              >
                <ProjectFlowIcon name="folder-plus" />
                <span>{t("sessionList.newProject")}</span>
              </button>
              <button
                type="button"
                className="project-picker-row project-picker-new"
                data-keyboard-focus={
                  keyboardNavigation && keyboardFocusIndex === 1
                }
                onClick={() => {
                  if (disabled) return;
                  setOpen(false);
                  triggerRef.current?.focus();
                  onCreateFromFolder();
                }}
              >
                <ProjectFlowIcon name="folder" />
                <span>{t("chat.composer.createProjectFromFolder")}</span>
              </button>
            </div>
            {filtered.length > 0 ? (
              <div
                className="project-picker-list"
                role="menu"
                aria-label={t("chat.composer.searchProject")}
              >
                {filtered.map((project, index) => {
                  const active = project.key === currentKey;
                  return (
                    <button
                      key={project.key}
                      type="button"
                      className="project-picker-row"
                      data-keyboard-focus={
                        keyboardNavigation && keyboardFocusIndex === index + 2
                      }
                      role="menuitemradio"
                      aria-checked={active}
                      onClick={() => pick(project)}
                    >
                      <ProjectFlowIcon
                        name={active ? "folder-selected" : "folder"}
                      />
                      <span>{project.name}</span>
                      {active && <ProjectFlowIcon name="check" />}
                    </button>
                  );
                })}
              </div>
            ) : projects.length > 0 && needle ? (
              <div className="project-picker-status" role="status">
                {t("chat.composer.noProjects")}
              </div>
            ) : null}
          </div>,
          document.body,
        )}
    </div>
  );
}

/** 选择器胶囊上的标签：当前项目名 > 目录名 > 公共目录 > 未选择。 */
function composerFolderLabel(
  cwd: string | null,
  systemWorkspace: boolean,
  projects: {
    key: string;
    name: string;
    cwd: string | null;
    projectId: string | null;
  }[],
  currentKey: string | null,
  t: (key: string) => string,
): string {
  const named = projects.find((project) => project.key === currentKey);
  if (named) return named.name;
  if (cwd) return projectName(cwd) || t("chat.composer.folderFallback");
  if (systemWorkspace) return t("chat.composer.publicFolderLabel");
  return t("chat.composer.pickFolderLabel");
}
