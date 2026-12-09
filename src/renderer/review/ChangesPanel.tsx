import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  historyDiffQueryOptions,
  refreshReviewQueries,
  reviewHistoryQueryOptions,
  reviewSnapshotQueryOptions,
  sameReviewIdentity,
} from "./queries";
import type { ReviewResource, ReviewReads } from "./queries";
import {
  FileText,
  MessageSquare,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import { Button, Tooltip } from "@heroui/react";
import { btn } from "../ui";
import { PatchDiff } from "./PatchDiff";
import { RestoreDialog } from "./RestoreDialog";
import type { RestoreTarget } from "./RestoreDialog";
import { TurnHistorySwitcher } from "./TurnHistorySwitcher";
import {
  REVIEW_TURN_PROMPT,
  reviewFilePrompt,
  reviewStatusLetter,
  type ReviewCommand,
  type ReviewFile,
  type ReviewFileStatus,
  type ReviewResult,
} from "../../shared/review";

/** 单一变更列表条目：工作区 diff 为主，本回合 Agent 碰过的文件带 fromTurn 标记。 */
type MergedFile = {
  path: string;
  status: ReviewFileStatus;
  patch?: ReviewFile["patch"];
  tooLarge?: boolean;
  fromTurn: boolean;
};


const statusTone: Record<ReviewFileStatus, string> = {
  modified: "text-muted",
  added: "text-success",
  deleted: "text-danger",
  untracked: "text-success",
  conflict: "text-danger",
};

export function ChangesPanel({
  resource,
  reads,
  review,
  onFailure,
  onReviewTurn,
  headerEnd,
}: {
  resource: ReviewResource | null;
  reads: ReviewReads;
  review: (command: ReviewCommand) => Promise<ReviewResult>;
  onFailure: (error: unknown) => void;
  onReviewTurn: (prompt: string) => void;
  headerEnd?: ReactNode;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const sample = useQuery(reviewSnapshotQueryOptions(reads, resource));
  const turn = sample.data?.turn ?? null;
  const workspace = sample.data?.workspace ?? null;
  const gitStatus = sample.data?.gitStatus ?? null;
  const history = useQuery(reviewHistoryQueryOptions(reads, resource));
  const [viewingRunId, setViewingRunId] = useState<string | null>(null);
  const historyDiff = useQuery(historyDiffQueryOptions(reads, resource, viewingRunId));
  const sessionId = resource?.sessionId ?? null;
  const unbound = !resource?.hasWorkspace;
  const stale = sample.isStale || sample.isFetching || sample.isError;
  const [expanded, setExpanded] = useState<string | null>(null);
  const [restore, setRestore] = useState<RestoreTarget | null>(null);
  const [restoring, setRestoring] = useState(false);
  const restoreInFlight = useRef(false);
  const reviewRef = useRef(review);
  reviewRef.current = review;
  const failRef = useRef(onFailure);
  failRef.current = onFailure;
  const resourceRef = useRef(resource);
  resourceRef.current = resource;

  useEffect(() => {
    setExpanded(null);
    setRestore(null);
    setViewingRunId(null);
  }, [resource?.sessionId, resource?.sourceCwd, resource?.executionCwd, resource?.hasWorkspace]);
  useLayoutEffect(() => {
    setRestore(null);
  }, [turn?.runId, sample.isFetching]);

  // 历史条目不再存在（未来若加入保留策略）时自动回到最新一轮；仅数据存在时判断，
  // 加载或读取失败保持当前选择，错误行可见。
  useEffect(() => {
    if (!viewingRunId || history.isFetching || !history.data) return;
    if (!history.data.some((run) => run.runId === viewingRunId)) setViewingRunId(null);
  }, [viewingRunId, history.isFetching, history.data]);

  // 单一列表：本回合 Agent 碰过的文件置顶（还原锚点在 checkpoint，diff 用 turn 补丁），
  // 其余未提交改动按工作区顺序排在后面。同路径先到先得，turn 优先。
  const merged = useMemo<MergedFile[]>(() => {
    const turnFiles = turn?.files ?? [];
    const workspaceFiles =
      workspace?.kind === "workspace" ? workspace.files : [];
    const entries: MergedFile[] = [];
    const seen = new Set<string>();
    const push = (file: ReviewFile, fromTurn: boolean) => {
      if (seen.has(file.path)) return;
      seen.add(file.path);
      entries.push({
        path: file.path,
        status: file.status,
        ...(file.patch ? { patch: file.patch } : {}),
        ...(file.tooLarge ? { tooLarge: true } : {}),
        fromTurn,
      });
    };
    for (const file of turnFiles) push(file, true);
    for (const file of workspaceFiles) push(file, false);
    return entries;
  }, [turn, workspace]);

  const skipped = useMemo(() => {
    const combined = [...(turn?.skipped ?? []), ...(workspace?.skipped ?? [])];
    const seen = new Set<string>();
    return combined.filter((item) => {
      const key = `${item.path}:${item.reason}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [turn, workspace]);

  const hasTurnChanges = (turn?.files.length ?? 0) > 0;

  // 历史视图：仅显示选中轮 checkpoint 的文件；fromTurn 恒为 false（只读浏览，
  // ChangeFileRow 自动无还原入口），无工作区段合并。
  const viewingTurn = viewingRunId ? historyDiff.data ?? null : null;
  const viewingUnavailable = !!viewingRunId && historyDiff.isError;
  const historyEntries = useMemo<MergedFile[]>(() => {
    if (!viewingTurn) return [];
    return viewingTurn.files.map((file) => ({
      path: file.path,
      status: file.status,
      ...(file.patch ? { patch: file.patch } : {}),
      ...(file.tooLarge ? { tooLarge: true } : {}),
      fromTurn: false,
    }));
  }, [viewingTurn]);
  const visibleFiles = viewingRunId ? historyEntries : merged;
  const visibleSkipped = viewingRunId ? viewingTurn?.skipped ?? [] : skipped;
  const headerCount = viewingRunId ? historyEntries.length : merged.length;
  const turnTotals = useMemo(() => {
    if (!viewingTurn) return null;
    return {
      additions: viewingTurn.files.reduce((sum, file) => sum + (file.patch?.additions ?? 0), 0),
      deletions: viewingTurn.files.reduce((sum, file) => sum + (file.patch?.deletions ?? 0), 0),
    };
  }, [viewingTurn]);

  useEffect(() => {
    if (!visibleFiles.length) {
      setExpanded(null);
      return;
    }
    setExpanded((current) => {
      if (current && visibleFiles.some((file) => file.path === current))
        return current;
      return visibleFiles.length === 1 ? visibleFiles[0].path : null;
    });
  }, [visibleFiles]);

  const confirmRestore = async () => {
    const captured = resource;
    if (!captured?.hasWorkspace || !restore || restoreInFlight.current || stale ||
      restore.runId !== turn?.runId) return;
    const current = () => sameReviewIdentity(resourceRef.current, captured);
    restoreInFlight.current = true;
    setRestoring(true);
    try {
      await reviewRef.current(
        restore.scope === "all"
          ? { action: "restoreTurn", sessionId: captured.sessionId, expectedRunId: restore.runId }
          : { action: "restoreTurnFile", sessionId: captured.sessionId, expectedRunId: restore.runId, path: restore.path },
      );
      await refreshReviewQueries(client, captured);
      if (current()) setRestore(null);
    } catch (error) {
      failRef.current(error);
    } finally {
      restoreInFlight.current = false;
      setRestoring(false);
    }
  };

  const openFile = (path: string, fromTurn: boolean) => {
    if (!sessionId) return;
    void reviewRef
      .current({
        action: "openFile",
        sessionId,
        path,
        scope: fromTurn ? "turn" : "workspace",
      })
      .catch(failRef.current);
  };

  const gitUnavailable = gitStatus?.kind === "unavailable";
  const notGit = !gitUnavailable && (workspace?.kind === "none" || gitStatus?.kind === "none");
  const empty = viewingRunId
    ? viewingUnavailable
      ? ""
      : historyDiff.isFetching && !viewingTurn
        ? t("reviewCopy.loadingChanges")
        : t("reviewCopy.noTurnChanges")
    : !sessionId
    ? t("reviewCopy.emptySession")
    : unbound && !resource?.hasWorkspace
      ? t("reviewCopy.emptyUnbound")
      : sample.isError && !sample.data
        ? ""
        : sample.isFetching && !sample.data
          ? t("reviewCopy.loadingChanges")
        : merged.length === 0 && gitUnavailable
          ? t("reviewCopy.noTurnChanges")
          : merged.length === 0 && notGit
            ? t("reviewCopy.notGit")
            : t("reviewCopy.noChanges");

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
      data-testid="changes-panel"
    >
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1.5">
        <span
          className="min-w-0 flex-1 px-0.5 text-[12px] font-medium text-muted"
          aria-label={t("reviewCopy.changedFiles")}
        >
          {t("reviewCopy.changes")}{headerCount > 0 ? ` (${headerCount})` : ""}
          {turnTotals && (turnTotals.additions > 0 || turnTotals.deletions > 0) && (
            <span className="ml-1.5 font-mono">
              {turnTotals.additions > 0 && (
                <span className="text-success">+{turnTotals.additions}</span>
              )}
              {turnTotals.additions > 0 && turnTotals.deletions > 0 ? " " : ""}
              {turnTotals.deletions > 0 && (
                <span className="text-danger">−{turnTotals.deletions}</span>
              )}
            </span>
          )}
        </span>
        {hasTurnChanges && !viewingRunId && (
          <button
            type="button"
            className={`${(ghostBtn) || ""} enabled:cursor-pointer disabled:cursor-not-allowed!`}
            onClick={() => onReviewTurn(REVIEW_TURN_PROMPT)}
          >
            {t("reviewCopy.review")}
          </button>
        )}
        {hasTurnChanges && !viewingRunId && (
          <button
            type="button"
            className={`${ghostBtn} text-danger hover:bg-danger-soft hover:text-danger enabled:cursor-pointer disabled:cursor-not-allowed!`}
            disabled={restoring || stale}
            onClick={() => turn?.runId && setRestore({ scope: "all", runId: turn.runId })}
          >
            {t("reviewCopy.restore")}
          </button>
        )}
        {!unbound && (
          <TurnHistorySwitcher
            runs={history.data ?? []}
            value={viewingRunId}
            onChange={setViewingRunId}
            loading={history.isFetching}
          />
        )}
        <button
          type="button"
          className={`${(iconBtn) || ""} enabled:cursor-pointer disabled:cursor-not-allowed!`}
          title={t("reviewCopy.refresh")}
          aria-label={t("reviewCopy.refreshChanges")}
          disabled={(!viewingRunId && sample.isFetching) || (viewingRunId && historyDiff.isFetching) || !resource?.hasWorkspace}
          onClick={() => void refreshReviewQueries(client, resource)}
        >
          <RefreshCw size={14} />
        </button>
        {headerEnd}
      </div>
      {!viewingRunId && sample.isFetching && sample.data && <p role="status" className="px-3 py-1 text-xs text-muted">{t("reviewQuery.refreshing")}</p>}
      {!viewingRunId && gitStatus?.kind === "unavailable" && (
        <p role="status" className="m-0 px-3 py-1 text-xs text-muted">
          {t("reviewQuery.gitUnavailable")}
        </p>
      )}
      {!viewingRunId && sample.isError && <p role="alert" className="m-0 flex items-center gap-2 px-3 py-1 text-xs text-danger">
        <span>{t("reviewQuery.loadFailed")}</span>
        <button type="button" className={btn} disabled={sample.isFetching}
          onClick={() => void refreshReviewQueries(client, resource)}>{t("projectFiles.retry")}</button>
      </p>}
      {viewingUnavailable && <p role="alert" className="m-0 flex items-center gap-2 px-3 py-1 text-xs text-danger">
        <span>{t("reviewQuery.loadFailed")}</span>
        <button type="button" className={btn} disabled={historyDiff.isFetching}
          onClick={() => void refreshReviewQueries(client, resource)}>{t("projectFiles.retry")}</button>
      </p>}
      {history.isError && <p role="alert" className="m-0 flex items-center gap-2 px-3 py-1 text-xs text-danger">
        <span>{t("reviewQuery.loadFailed")}</span>
        <button type="button" className={btn} disabled={history.isFetching}
          onClick={() => void refreshReviewQueries(client, resource)}>{t("projectFiles.retry")}</button>
      </p>}
      {!viewingRunId && sample.isStale && !sample.isFetching && !sample.isError && sample.data && <p role="status" className="px-3 py-1 text-xs text-muted">{t("reviewQuery.stale")}</p>}
      {!viewingRunId && turn?.bashUntouched && (
        <p className="m-0 shrink-0 px-3 py-1 text-[11px] text-muted">
          {t("reviewCopy.checkpointNotice")}
        </p>
      )}
      {visibleFiles.length === 0 ? (
        <div className="px-3 pt-4">
          {empty && <p className="m-0 text-[12.5px] leading-relaxed text-muted">{empty}</p>}
        </div>
      ) : (
        <ul
          className="m-0 min-h-0 flex-1 list-none overflow-auto p-0"
          aria-label={t("reviewCopy.changedFiles")}
        >
          {visibleFiles.map((file) => (
            <ChangeFileRow
              key={file.path}
              file={file}
              expanded={expanded === file.path}
              displayOnly={viewingRunId !== null}
              onToggle={() =>
                setExpanded((current) =>
                  current === file.path ? null : file.path,
                )
              }
              onRestore={() => turn?.runId && setRestore({ scope: "file", path: file.path, runId: turn.runId })}
              restoreDisabled={restoring || stale}
              onAsk={() => onReviewTurn(reviewFilePrompt(file.path))}
              onOpen={() => openFile(file.path, file.fromTurn)}
            />
          ))}
          {visibleSkipped.map((item) => (
            <li
              key={`${item.path}:${item.reason}`}
              className="px-3 py-1.5 text-[11px] text-muted"
            >
              {item.path} · {item.reason}
            </li>
          ))}
        </ul>
      )}
      <RestoreDialog
        restore={restore}
        onClose={() => setRestore(null)}
        onConfirm={() => void confirmRestore()}
        restoring={restoring}
        stale={stale}
        expectedRunId={turn?.runId}
      />
    </div>
  );
}

function ChangeFileRow({
  file,
  expanded,
  onToggle,
  onRestore,
  onAsk,
  onOpen,
  restoreDisabled,
  displayOnly,
}: {
  file: MergedFile;
  expanded: boolean;
  onToggle: () => void;
  onRestore: () => void;
  onAsk: () => void;
  onOpen: () => void;
  restoreDisabled: boolean;
  /** 历史轮次只读浏览：隐藏打开/提问/还原入口，diff 展开收起仍可用。 */
  displayOnly?: boolean;
}) {
  const { t } = useTranslation();
  const additions = file.patch?.additions ?? 0;
  const deletions = file.patch?.deletions ?? 0;
  return (
    <li className={`group ${expanded ? "bg-overlay/50" : "hover:bg-overlay/40"}`}>
      <div className="flex min-w-0 items-center gap-1 py-1 pl-2.5 pr-1">
        <button
          type="button"
          className="min-w-0 flex-1 cursor-pointer border-0 bg-transparent p-0 text-left enabled:cursor-pointer disabled:cursor-not-allowed!"
          onClick={onToggle}
          aria-expanded={expanded}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              className={`w-3 shrink-0 font-mono text-[11px] font-semibold ${statusTone[file.status]}`}
            >
              {reviewStatusLetter[file.status]}
            </span>
            <span className="min-w-0 flex-1 truncate text-[12.5px] text-foreground">
              {file.path}
            </span>
            {file.fromTurn && (
              <span
                className="shrink-0 rounded bg-overlay px-1 py-0.5 text-[10px] font-medium text-muted"
                title={t("reviewCopy.turnHint")}
              >
                {t("reviewCopy.thisTurn")}
              </span>
            )}
            {(additions > 0 || deletions > 0) && (
              <span className="shrink-0 font-mono text-[11px] text-muted">
                {additions > 0 && (
                  <span className="text-success">+{additions}</span>
                )}
                {additions > 0 && deletions > 0 ? " " : ""}
                {deletions > 0 && (
                  <span className="text-danger">−{deletions}</span>
                )}
              </span>
            )}
          </span>
        </button>
        <span className="flex shrink-0 items-center gap-0.5">
          {!displayOnly && (<>
          {/* 原生 title 会被 react-aria 的 filterDOMProps 剥离，悬停提示一律用 Tooltip。
           * 切不可换成原生 <button>：Tooltip 的 trigger props 走 FocusableContext，
           * 只有连 useFocusable 的 react-aria 组件（这里的 Button）会消费，
           * 原生 button 拿不到 hover/focus 处理器，提示永远不会弹。 */}
          <Tooltip>
            <Button
              isIconOnly
              className={`${(iconBtn) || ""} disabled:cursor-not-allowed! disabled:pointer-events-auto! aria-disabled:cursor-not-allowed! aria-disabled:pointer-events-auto! data-[disabled=true]:cursor-not-allowed! data-[disabled=true]:pointer-events-auto!`}
              aria-label={t("reviewCopy.openPath", { path: file.path })}
              onPress={onOpen}
            >
              <FileText className="size-3.5" />
            </Button>
            <Tooltip.Content placement="top">{t("reviewCopy.openEditor")}</Tooltip.Content>
          </Tooltip>
          <Tooltip>
            <Button
              isIconOnly
              className={`${(iconBtn) || ""} disabled:cursor-not-allowed! disabled:pointer-events-auto! aria-disabled:cursor-not-allowed! aria-disabled:pointer-events-auto! data-[disabled=true]:cursor-not-allowed! data-[disabled=true]:pointer-events-auto!`}
              aria-label={t("reviewCopy.reviewPath", { path: file.path })}
              onPress={onAsk}
            >
              <MessageSquare className="size-3.5" />
            </Button>
            <Tooltip.Content placement="top">{t("reviewCopy.askFile")}</Tooltip.Content>
          </Tooltip>
          {file.fromTurn && (
            <button
              type="button"
              className={`${(iconBtn) || ""} enabled:cursor-pointer disabled:cursor-not-allowed!`}
              title={t("reviewCopy.restoreFile")}
              aria-label={t("reviewCopy.restorePath", { path: file.path })}
              onClick={onRestore}
              disabled={restoreDisabled}
            >
              <RotateCcw size={14} />
            </button>
          )}
          </>)}
        </span>
      </div>
      {expanded && file.patch ? (
        <PatchDiff patch={file.patch} testId="review-patch" compact />
      ) : null}
      {expanded && !file.patch ? (
        <p className="m-0 border-t border-border px-3 py-1 text-[11px] text-muted">
          {file.tooLarge ? t("reviewCopy.tooLarge") : t("reviewCopy.noDiff")}
        </p>
      ) : null}
    </li>
  );
}

const iconBtn =
  "inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-muted hover:bg-surface hover:text-foreground";

const ghostBtn =
  "inline-flex h-7 cursor-pointer items-center rounded-md border-0 bg-transparent px-1.5 text-[11.5px] font-medium text-muted hover:bg-overlay hover:text-foreground";
