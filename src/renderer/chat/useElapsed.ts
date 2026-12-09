import { useEffect, useState } from "react";

/** Milliseconds since a phase started, ticking once per second while active.
 *
 * 跳变必须对齐整秒边界：显示值在渲染时读取 Date.now()，而流式渲染的时机
 * 是随机的；若定时器相位与 startedAt 无关，「跨过秒边界的第一次渲染」会
 * 落在任意位置，肉眼看到的秒间隔就会忽快忽快（<1s 或 >1s）。这里改用
 * 按真实相位自校正的 setTimeout 链，保证每个边界处都恰好触发一次渲染。
 * 计时在组件本地 state 进行：props 不变，不影响 memo/stabilize 体系；
 * 事件不再到达（如静默的长工具）时秒数也会持续跳动，不会显得卡死。 */
export function useElapsedSince(startedAt: number | null, active: boolean) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active || startedAt == null) return;
    let timer = 0;
    const schedule = () => {
      // 距下一个整秒边界的毫秒数；每次触发后按真实流逝时间重排，不累积漂移。
      const rest = 1000 - (Math.max(0, Date.now() - startedAt) % 1000);
      timer = window.setTimeout(() => {
        setTick((value) => value + 1);
        schedule();
      }, rest);
    };
    schedule();
    return () => window.clearTimeout(timer);
  }, [active, startedAt]);
  if (!active || startedAt == null) return null;
  return Math.max(0, Date.now() - startedAt);
}
