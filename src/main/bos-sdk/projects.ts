import { z } from "zod";
import {
  SdkProjectAction,
  SdkProjectStatus,
  SdkResultCode,
} from "../../shared/enums/sdk";
import { SIDEBAR_PAGE_SIZE } from "../../shared/sdk-directory";
import { UserFacingError } from "../../shared/user-error";
import type { BosSdk } from "./service";

const projectId = z.string().regex(/^[1-9]\d*$/);
// The SDK persists source folders on both create and list responses.
const folderList = z.array(z.string().min(1).max(4096)).max(32);
export const sdkProjectSchema = z
  .object({
    id: projectId,
    pc_device_id: z.string().regex(/^\d+$/),
    name: z
      .string()
      .trim()
      .min(1)
      .refine(
        (value) => [...value].length <= 50,
        "Project name must contain at most 50 characters",
      ),
    sort_order: z.number().int(),
    status: z.literal(SdkProjectStatus.Active),
    // Older service responses omit this field; the current contract treats them as Work.
    chat_work: z.union([z.literal(1), z.literal(2)]).default(2),
    pin: z.union([z.literal(0), z.literal(1)]).optional(),
    pinned_at: z.string().nullish(),
    folder_list: folderList.readonly().optional(),
    created_at: z.string().optional(),
  })
  .readonly();
export type SdkProject = z.infer<typeof sdkProjectSchema>;
const projectPageSchema = z.object({
  projects: z.array(sdkProjectSchema),
  has_more: z.boolean(),
});
const projectName = z
  .string()
  .trim()
  .min(1)
  .refine(
    (value) => [...value].length <= 50,
    "Project name must contain at most 50 characters",
  );

function nextSortOrder(maximum: number | undefined, increment: number): number {
  const value = Math.max(0, maximum ?? 0) + increment;
  if (!Number.isSafeInteger(value))
    throw new UserFacingError({
      kind: "failed", outcome: "not_started", code: "sdk_project_order_overflow",
      reason: "Project sort order exceeds the safe integer range.",
    });
  return value;
}

export function sdkProjectOrderChanged(): UserFacingError {
  return new UserFacingError({
    kind: "failed", outcome: "not_started", code: "sdk_project_order_changed",
    reason: "The project list changed. Drag again after it reloads.",
  });
}

export function sdkProjectOrderUnconfirmed(names: readonly string[], cause?: unknown) {
  return new UserFacingError({
    kind: "failed", outcome: "unknown", code: "sdk_project_order_unconfirmed",
    reason: "Project order changes could not be confirmed.",
    projectNames: names,
  }, cause);
}

/** The SDK owns project facts; Main owns folders and OMP session associations. */
export class SdkProjects {
  private uiMode: 1 | 2 = 2;
  private selectionQueue: Promise<unknown> = Promise.resolve();
  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const operation = this.selectionQueue.catch(() => undefined).then(task);
    this.selectionQueue = operation;
    return operation;
  }
  async selectUiMode(mode: 1 | 2 = this.uiMode): Promise<void> {
    this.uiMode = mode;
    await this.exclusive(async () => {
      if (!(await this.sdk.setUiChatWork(mode)))
        throw new Error("SDK UI chat_work selection failed");
    });
  }
  constructor(
    private readonly sdk: Pick<
      BosSdk,
      | "loginState"
      | "projectCall"
      | "projectList"
      | "sdkCall"
      | "refreshProjects"
      | "setUiChatWork"
      | "withUiScope"
      | "supportsProjectUpdate"
    > & Partial<Pick<BosSdk, "supportsPinnedProjects" | "getPinnedProjectCount" | "getPinnedProject">>,
    private readonly restoreFailed: () => void = () => {},
    private readonly login: BosSdk["loginState"] = () => sdk.loginState(),
  ) {}
  private async scope() {
    const login = await this.login();
    if (login.loggedIn && !login.deviceId)
      throw new Error("SDK Project device identity unavailable");
    return { ...login, filter: login.loggedIn ? login.deviceId : "" };
  }
  private async assertScope(expected: Awaited<ReturnType<SdkProjects["scope"]>>) {
    const current = await this.scope();
    if (current.loggedIn !== expected.loggedIn || current.deviceId !== expected.deviceId ||
        current.pcBindingId !== expected.pcBindingId)
      throw sdkProjectOrderChanged();
  }
  private isInScope(row: SdkProject, scope: Awaited<ReturnType<SdkProjects["scope"]>>) {
    return row.pc_device_id === scope.deviceId || (!scope.loggedIn && row.pc_device_id === "0");
  }
  async listPage(mode: 1 | 2, page: number, pageSize: number) {
    const scope = await this.scope();
    return this.readUnpinnedPage(scope, mode, page, pageSize);
  }

  private async readUnpinnedPage(
    scope: Awaited<ReturnType<SdkProjects["scope"]>>,
    mode: 1 | 2,
    page: number,
    pageSize: number,
  ) {
    const raw = await this.sdk.sdkCall("projectListUnpinnedByType", scope.filter, mode, page, pageSize);
    const { projects, has_more } = projectPageSchema.parse(JSON.parse(raw));
    if (
      projects.length > pageSize ||
      new Set(projects.map((row) => row.id)).size !== projects.length ||
      projects.some((row) =>
        row.pin !== 0 || row.chat_work !== mode || (scope.loggedIn && !this.isInScope(row, scope)))
    ) {
      throw new Error("SDK unpinned Project page has invalid rows");
    }
    return { projects, hasMore: has_more };
  }

  private async readPage(
    scope: Awaited<ReturnType<SdkProjects["scope"]>>,
    mode: 1 | 2,
    page: number,
    pageSize: number,
  ) {
    const reply = projectPageSchema.parse(
      JSON.parse(await this.sdk.projectList(scope.filter, page, pageSize)),
    );
    const rows = reply.projects;
    if (
      rows.length > pageSize ||
      (reply.has_more && rows.length !== pageSize) ||
      new Set(rows.map((row) => row.id)).size !== rows.length ||
      rows.some((row) => !this.isInScope(row, scope))
    ) {
      throw new Error("SDK Project page has invalid rows");
    }
    return {
      projects: rows.filter((row) => row.chat_work === mode),
      hasMore: reply.has_more,
    };
  }

  async list(): Promise<{ projects: readonly SdkProject[] }> {
    const scope = await this.scope();
    const projects: SdkProject[] = [];
    try {
      for (const mode of [1, 2] as const) {
        await this.sdk.withUiScope(mode, async () => {
          const rows = new Map<string, SdkProject>();
          for (let page = 1; ; page++) {
            const result = await this.readPage(scope, mode, page, SIDEBAR_PAGE_SIZE);
            for (const project of result.projects) {
              if (rows.has(project.id)) throw new Error("SDK Project list has a duplicate ID");
              rows.set(project.id, project);
            }
            if (!result.hasMore) break;
          }
          // Keep pinned project metadata when it is absent from the regular pages.
          for (const pinned of await this.readPinned(scope, mode)) rows.set(pinned.id, pinned);
          for (const row of rows.values()) projects.push(row);
        });
      }
    } finally {
      await this.sdk.setUiChatWork(this.uiMode);
    }
    if (new Set(projects.map((project) => project.id)).size !== projects.length)
      throw new Error("SDK Project list has a duplicate ID");
    return { projects };
  }
  private async readPinned(scope: Awaited<ReturnType<SdkProjects["scope"]>>, mode: 1 | 2) {
    const { sdk } = this;
    if (!sdk.supportsPinnedProjects?.() || !sdk.getPinnedProjectCount || !sdk.getPinnedProject)
      return [];
    const count = z.number().int().nonnegative().parse(await sdk.getPinnedProjectCount());
    const pinned = new Map<string, SdkProject>();
    for (let index = 0; index < count; index++) {
      const raw = await sdk.getPinnedProject(index);
      const row = sdkProjectSchema.parse(JSON.parse(raw));
      if (row.pin !== 1 || row.chat_work !== mode || !this.isInScope(row, scope) || pinned.has(row.id))
        throw new Error("SDK pinned Project list has invalid rows");
      pinned.set(row.id, row);
    }
    return pinned.values();
  }
  private async result(
    action: Exclude<SdkProjectAction, typeof SdkProjectAction.List>,
    params: object,
  ): Promise<unknown> {
    const response = z
      .object({ code: z.number().int(), data: z.unknown() })
      .parse(
        JSON.parse(await this.sdk.projectCall(action, JSON.stringify(params))),
      );
    if (response.code !== SdkResultCode.Ok)
      throw new Error(`SDK Project request failed (${response.code})`);
    return response.data;
  }
  async create(
    name: string,
    sortOrder = 0,
    chatWork: 1 | 2 = 2,
    folders?: readonly string[],
  ): Promise<SdkProject> {
    return this.exclusive(() =>
      this.createSelected(name, sortOrder, chatWork, folders),
    );
  }
  async createAtTop(name: string, chatWork: 1 | 2, folders?: readonly string[]) {
    return this.exclusive(() => this.createSelected(name, undefined, chatWork, folders));
  }

  async reorderFirstPage(mode: 1 | 2, orderedIds: readonly string[], validateView = () => {}) {
    const scope = await this.scope();
    return this.sdk.withUiScope(mode, async () => {
      validateView();
      const { projects: ordinary } = await this.readUnpinnedPage(scope, mode, 1, SIDEBAR_PAGE_SIZE);
      const ids = new Set(orderedIds);
      if (ids.size !== orderedIds.length || ids.size !== ordinary.length ||
          ordinary.some((row) => !ids.has(row.id) || !this.isInScope(row, scope)))
        throw sdkProjectOrderChanged();
      if (ordinary.every((row, index) => row.id === orderedIds[index]))
        return { projects: ordinary, unconfirmed: [] };

      const maximum = (await this.readPage(scope, mode, 1, 1)).projects[0]?.sort_order;
      const top = nextSortOrder(maximum, orderedIds.length);
      const desired = new Map(orderedIds.map((id, index) => [id, top - index]));
      const names = ordinary.map((row) => row.name);
      let failure: unknown;
      await this.assertScope(scope);
      validateView();
      try {
        for (const [id, sortOrder] of desired) {
          const updated = await this.update(id, { sortOrder });
          if (updated.chat_work !== mode || updated.sort_order !== sortOrder || !this.isInScope(updated, scope))
            throw new Error("SDK Project order response mismatch");
          await this.assertScope(scope);
        }
      } catch (error) {
        failure = error;
      }

      try {
        await this.assertScope(scope);
        const confirmed = await this.readUnpinnedPage(scope, mode, 1, SIDEBAR_PAGE_SIZE);
        await this.assertScope(scope);
        const actual = new Map(confirmed.projects.map(row => [row.id, row.sort_order]));
        const unconfirmed = ordinary.filter(row => actual.get(row.id) !== desired.get(row.id));
        const relativeOrder = [...actual.keys()].filter(id => ids.has(id));
        return {
          projects: confirmed.projects,
          unconfirmed: unconfirmed.length
            ? unconfirmed.map(row => row.name)
            : relativeOrder.every((id, index) => id === orderedIds[index]) ? [] : names,
          failure,
        };
      } catch (error) {
        throw sdkProjectOrderUnconfirmed(names, failure ?? error);
      }
    });
  }

  private async createSelected(
    name: string,
    sortOrder: number | undefined,
    chatWork: 1 | 2,
    folders?: readonly string[],
  ): Promise<SdkProject> {
    const validName = projectName.parse(name);
    const validFolders =
      folders === undefined ? undefined : folderList.parse(folders);
    const scope = await this.scope();
    try {
      const response = await this.sdk.withUiScope(
        chatWork,
        async () => {
          const value = sortOrder ?? nextSortOrder(
            (await this.readPage(scope, chatWork, 1, 1)).projects[0]?.sort_order, 1,
          );
          if (sortOrder === undefined) await this.assertScope(scope);
          return this.result(SdkProjectAction.Create, {
            ...(scope.loggedIn ? { pc_device_id: scope.deviceId } : {}),
            projects: [
              {
                name: validName,
                sort_order: z.number().int().parse(value),
                ...(validFolders !== undefined
                  ? { folder_list: validFolders }
                  : {}),
              },
            ],
          });
        },
        true,
      );
      const [created] = z.array(sdkProjectSchema).length(1).parse(response);
      if (!this.isInScope(created!, scope))
        throw new Error("SDK Project response belongs to another PC");
      if (created!.chat_work !== chatWork)
        throw new Error("SDK Project chat_work mismatch");
      return created!;
    } finally {
      // Restore the user's page. A restore failure cannot undo a created row
      // or replace the original creation error; report it at the host boundary.
      let restored = false;
      try {
        restored = await this.sdk.setUiChatWork(this.uiMode);
      } catch {
        /* Report below. */
      }
      if (!restored) {
        try {
          this.restoreFailed();
        } catch {
          /* Observers cannot change creation outcomes. */
        }
      }
    }
  }
  async rename(id: string, name: string): Promise<SdkProject> {
    return this.update(id, { name });
  }
  /** False when the loaded SDK build cannot update projects; folder sync then
   * stays local instead of failing the user's directory change. */
  supportsUpdate(): boolean {
    return this.sdk.supportsProjectUpdate();
  }
  async update(
    id: string,
    change: {
      name?: string;
      sortOrder?: number;
      folders?: readonly string[];
      pin?: 0 | 1;
    },
  ): Promise<SdkProject> {
    projectId.parse(id);
    const params = {
      id,
      ...(change.pin !== undefined ? { pin: change.pin } : {}),
      ...(change.name !== undefined
        ? { name: projectName.parse(change.name) }
        : {}),
      ...(change.sortOrder !== undefined
        ? { sort_order: z.number().int().parse(change.sortOrder) }
        : {}),
      // Mirror create: omit source folders when the caller does not change them.
      ...(change.folders !== undefined ? { folder_list: folderList.parse(change.folders) } : {}),
    };
    try {
      const result = sdkProjectSchema.parse(await this.result(SdkProjectAction.Update, params));
      if (result.id !== id || (change.pin !== undefined && result.pin !== change.pin))
        throw new Error("SDK Project response mismatch");
      return result;
    } catch (error) {
      if (change.pin === undefined || !(error instanceof z.ZodError || error instanceof SyntaxError))
        throw error;
      throw new UserFacingError({
        kind: "failed",
        outcome: "unknown",
        code: "sdk_project_pin_unconfirmed",
        reason: "The SDK did not return a valid project pin update result.",
      }, error);
    }
  }
  async remove(id: string): Promise<void> {
    projectId.parse(id);
    const result = z
      .object({ id: projectId })
      .parse(await this.result(SdkProjectAction.Delete, { id }));
    if (result.id !== id) throw new Error("SDK Project response ID mismatch");
  }
  async refresh(): Promise<void> {
    if (!(await this.sdk.refreshProjects()))
      throw new Error("SDK Project refresh failed");
  }
}
