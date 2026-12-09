import { UserFacingError } from "../../shared/user-error";

// Main-only maintenance lock, shared by local, remote and scheduled entry points.
let locked = false;
let startupUnavailable = false;
let admitted = 0;
export const updateAdmission = {
  get locked() {
    return locked || startupUnavailable;
  },
  get active() {
    return admitted > 0;
  },
  get activeCount() {
    return admitted;
  },
  lock() {
    locked = true;
  },
  unlock() {
    locked = false;
  },
  markStartupUnavailable() {
    startupUnavailable = true;
  },
  assertOpen() {
    if (startupUnavailable)
      throw new UserFacingError({
        kind: "unavailable",
        outcome: "not_started",
        reason: "工作区暂时无法打开。",
      });
    if (locked)
      throw new UserFacingError({
        kind: "unavailable",
        outcome: "not_started",
        reason: "BosAgent 正在准备更新，请取消更新后再开始新任务。",
      });
  },
  async run<T>(task: () => Promise<T>, draining = false): Promise<T> {
    if (startupUnavailable || !draining) this.assertOpen();
    admitted++;
    try {
      return await task();
    } finally {
      admitted--;
    }
  },
};
