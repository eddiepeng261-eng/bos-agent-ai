import { randomUUID } from "node:crypto";
import {
  ACCOUNT_QUOTA_CHANNEL,
  accountQuotaRequestSchema,
} from "../../shared/account-quota";
import { readAccountQuotas, type AccountQuotaSource } from "./account-quota";
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from "electron";
import {
  USAGE_CHANGED_CHANNEL,
  USAGE_READ_CHANNEL,
  usageReadSchema,
} from "../../shared/usage";
import type { OmpDataPaths } from "../omp/data-paths";
import type { OmpSessionIndexStore } from "../omp/session-index";
import { usageService } from "./service";

export function registerUsageIpc(
  ipc: Pick<IpcMain, "handle">,
  trust: (event: IpcMainInvokeEvent) => void,
  paths: () => OmpDataPaths,
  index: () => OmpSessionIndexStore | undefined,
  window: () => BrowserWindow | null,
  quotaSource?: () => Promise<AccountQuotaSource>,
  observeQuota?: (fact: {
    operationId: string;
    accounts: number;
    failed: number;
  }) => void,
) {
  ipc.handle(ACCOUNT_QUOTA_CHANNEL, async (event, raw: unknown) => {
    trust(event);
    const request = accountQuotaRequestSchema.parse(raw);
    if (!quotaSource) throw new Error("Account quota service unavailable");
    const operationId = randomUUID();
    const observe = (failed: number) => {
      try {
        observeQuota?.({ operationId, accounts: request.length, failed });
      } catch {
        /* Observability must not affect reads. */
      }
    };
    try {
      const result = await readAccountQuotas(request, await quotaSource());
      observe(
        result.accounts.filter((account) => account.status === "error").length,
      );
      return result;
    } catch {
      observe(request.length);
      throw new Error("Account quota read failed");
    }
  });
  ipc.handle(USAGE_READ_CHANNEL, async (event, raw: unknown) => {
    trust(event);
    const read = usageReadSchema.parse(raw);
    const store = index();
    if (!store) throw new Error("Usage is unavailable");
    const records = await store.list();
    records.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const sessions = records.map(({ sessionId, kind, title }) => ({
      sessionId,
      kind,
      title,
    }));
    const service = usageService(paths());
    service.onChanged = () => {
      const target = window();
      if (target && !target.isDestroyed())
        target.webContents.send(USAGE_CHANGED_CHANNEL);
    };
    return service.run({ read, sessions });
  });
}
