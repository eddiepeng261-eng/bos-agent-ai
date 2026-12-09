import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ToolPatch } from "../../shared/tool-patch";

function visibleDiffLines(unified: string, omitHeaders: boolean): string[] {
  const lines = unified.split("\n");
  if (!omitHeaders) return lines;
  let index = 0;
  while (
    index < lines.length &&
    (lines[index].startsWith("diff ") ||
      lines[index].startsWith("---") ||
      lines[index].startsWith("+++"))
  )
    index += 1;
  return lines.slice(index);
}

export function PatchDiff({
  patch,
  testId = "tool-patch",
  compact = false,
}: {
  patch: ToolPatch;
  testId?: string;
  compact?: boolean;
}) {
  const lines = visibleDiffLines(patch.unified, compact);
  const preRef = useRef<HTMLPreElement>(null);
  // 未滚动到底部时显示底部渐隐，提示 diff 框内还能继续滚动。
  const [hiddenBelow, setHiddenBelow] = useState(false);
  // compact 模式下动态撑到窗口底部：上限 = 窗口高度 - diff 框顶部位置，
  // 上方有多少工具条/警告行都能自适应。
  const [maxHeight, setMaxHeight] = useState<number | undefined>(undefined);

  const syncScroll = useCallback(() => {
    const el = preRef.current;
    if (!el) return;
    setHiddenBelow(el.scrollTop + el.clientHeight < el.scrollHeight - 1);
  }, []);

  const measure = useCallback(() => {
    const el = preRef.current;
    if (!el || !compact) return;
    const visible = window.innerHeight - el.getBoundingClientRect().top;
    setMaxHeight(Math.max(120, Math.floor(visible)));
  }, [compact]);

  // 补丁内容变化后重算高度和滚动状态。
  useLayoutEffect(() => {
    measure();
    syncScroll();
  }, [measure, syncScroll, patch.unified]);
  // 面板/窗口尺寸变化（pre 盒子变化）后重算。
  useEffect(() => {
    const el = preRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      measure();
      syncScroll();
    });
    observer.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [measure, syncScroll]);

  return (
    <div className={`relative ${compact ? "" : "mt-2"}`}>
      <pre
        ref={preRef}
        onScroll={syncScroll}
        style={compact ? { maxHeight } : undefined}
        className={
          compact
            ? "m-0 overflow-auto border-t border-border bg-background px-2.5 py-2 font-mono text-[11px] leading-[1.45]"
            : "m-0 max-h-[min(60vh,28rem)] overflow-auto rounded-md border border-border bg-surface p-2.5 font-mono text-[11.5px] leading-[1.45]"
        }
        data-testid={testId}
      >
        {lines.map((line, index) => {
          const tone =
            line.startsWith("+") && !line.startsWith("+++")
              ? "text-success"
              : line.startsWith("-") && !line.startsWith("---")
                ? "text-danger"
                : "text-muted";
          return (
            <span key={index} className={`block whitespace-pre ${tone}`}>
              {line || " "}
            </span>
          );
        })}
      </pre>
      {hiddenBelow && (
        <div
          aria-hidden
          className={`pointer-events-none absolute inset-x-0 bottom-0 h-7 bg-linear-to-t ${compact ? "from-background" : "from-surface"} to-transparent`}
        />
      )}
    </div>
  );
}
