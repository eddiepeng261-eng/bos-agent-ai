import { randomUUID } from "node:crypto";
import {
  link,
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  rmdir,
  unlink,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { renameReplacingFile } from "../../infrastructure/atomic-file.js";
import {
  FILE_TEXT_LIMIT,
  workspaceFileCommandSchema,
  type FileOperationFact,
  type WorkspaceFileCommand,
  type WorkspaceFileResult,
} from "../../shared/workspace-files.js";
import {
  checkedPath,
  FileOperationError,
  readBounded,
  validateRelative,
} from "./paths.js";
import { decodeText, readContent, versionOf } from "./content.js";
import { listFiles, searchFiles } from "./listing.js";
import { querySqlite } from "./sqlite.js";

export interface FileAccess {
  root: string;
  writable: boolean;
}
export class WorkspaceFileService {
  private readonly writes = new Map<string, Promise<void>>();
  constructor(
    private readonly access: (
      command: WorkspaceFileCommand,
    ) => Promise<FileAccess>,
    private readonly observe?: (fact: FileOperationFact) => void,
  ) {}
  async execute(raw: WorkspaceFileCommand): Promise<WorkspaceFileResult> {
    const operationId = randomUUID();
    const result = await this.run(raw);
    if (
      this.observe &&
      (!result.ok || ["save", "create", "move"].includes(raw.action))
    ) {
      try {
        this.observe({
          operationId,
          action: raw.action,
          outcome: result.ok ? "succeeded" : "failed",
          ...(!result.ok ? { reason: result.code } : {}),
        });
      } catch {
        /* Diagnostics never change an operation result. */
      }
    }
    return result;
  }
  private async run(raw: WorkspaceFileCommand): Promise<WorkspaceFileResult> {
    try {
      const command = workspaceFileCommandSchema.parse(raw);
      const mutation = ["save", "create", "move"].includes(command.action);
      const access = await this.access(command);
      const root = await realpath(access.root);
      if (!mutation) {
        const result = await this.read(root, access.writable, command);
        const current = await this.access(command);
        if ((await realpath(current.root)) !== root)
          throw new FileOperationError(
            "denied",
            "fileWorkbench.errors.executionChanged",
          );
        return result.ok && "writable" in result
          ? { ...result, writable: current.writable }
          : result;
      }
      const previous = this.writes.get(root) ?? Promise.resolve();
      const action = previous.then(async () => {
        // Reauthorize after queueing: permissions/worktree may have changed.
        const current = await this.access(command);
        if (!current.writable || (await realpath(current.root)) !== root)
          throw new FileOperationError(
            "denied",
            "fileWorkbench.errors.workspaceReadOnly",
          );
        return this.write(root, command);
      });
      const tail = action.then(
        () => {},
        () => {},
      );
      this.writes.set(root, tail);
      try {
        return await action;
      } finally {
        if (this.writes.get(root) === tail) this.writes.delete(root);
      }
    } catch (error) {
      if (error instanceof FileOperationError)
        return { ok: false, code: error.code, message: error.message };
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT")
        return {
          ok: false,
          code: "missing",
          message: "fileWorkbench.errors.missing",
        };
      if (code === "EEXIST" || code === "ENOTEMPTY")
        return {
          ok: false,
          code: "exists",
          message: "fileWorkbench.errors.exists",
        };
      if (code === "EACCES" || code === "EPERM" || code === "ELOOP")
        return {
          ok: false,
          code: "denied",
          message: "fileWorkbench.errors.denied",
        };
      return {
        ok: false,
        code: "unknown",
        message: "fileWorkbench.errors.unknown",
      };
    }
  }
  private async read(
    root: string,
    writable: boolean,
    command: WorkspaceFileCommand,
  ): Promise<WorkspaceFileResult> {
    if (command.action === "list")
      return {
        ok: true,
        kind: "entries",
        writable,
        ...(await listFiles(
          root,
          command.path,
          command.showIgnored,
          command.offset,
        )),
      };
    if (command.action === "search")
      return {
        ok: true,
        kind: "entries",
        writable,
        ...(await searchFiles(
          root,
          command.query,
          command.showIgnored,
          command.offset,
        )),
      };
    if (command.action === "read")
      return {
        ok: true,
        kind: "content",
        writable,
        content: await readContent(root, command.path),
      };
    if (command.action === "sqlite") {
      if ((await readContent(root, command.path)).type !== "sqlite")
        throw new FileOperationError(
          "invalid",
          "fileWorkbench.errors.notSqlite",
        );
      return {
        ok: true,
        kind: "sqlite",
        ...(await querySqlite(
          await checkedPath(root, command.path),
          command.query,
        )),
      };
    }
    throw new FileOperationError("invalid", "fileWorkbench.errors.unknownRead");
  }
  private async authorizeWrite(root: string, command: WorkspaceFileCommand) {
    const current = await this.access(command);
    if (!current.writable || (await realpath(current.root)) !== root)
      throw new FileOperationError(
        "denied",
        "fileWorkbench.errors.workspaceReadOnly",
      );
  }
  private async write(
    root: string,
    command: WorkspaceFileCommand,
  ): Promise<WorkspaceFileResult> {
    if (!("path" in command))
      throw new FileOperationError(
        "invalid",
        "fileWorkbench.errors.missingPath",
      );
    validateRelative(command.path);
    if (command.action === "create") {
      const target = await checkedPath(root, command.path, true);
      await this.authorizeWrite(root, command);
      if (command.kind === "directory") await mkdir(target);
      else {
        const handle = await open(target, "wx", 0o644);
        await handle.close();
      }
      return { ok: true, kind: "changed", path: command.path };
    }
    if (command.action === "move") {
      validateRelative(command.destination);
      if (
        command.destination.startsWith(`${command.path}/`) ||
        command.destination === command.path
      )
        throw new FileOperationError(
          "invalid",
          "fileWorkbench.errors.moveIntoSelf",
        );
      const source = await checkedPath(root, command.path);
      const destination = await checkedPath(root, command.destination, true);
      const info = await lstat(source);
      await this.authorizeWrite(root, command);
      if (info.isDirectory()) {
        // Reserve an empty destination exclusively. rename cannot replace a
        // non-empty directory; failure leaves the original tree untouched.
        await mkdir(destination);
        try {
          await rename(source, destination);
        } catch (error) {
          await rmdir(destination).catch(() => {});
          throw error;
        }
      } else if (info.isFile()) {
        await link(source, destination); // Exclusive; never overwrite a collision.
        try {
          await unlink(source);
        } catch (error) {
          await unlink(destination).catch(() => {});
          throw error;
        }
      } else
        throw new FileOperationError(
          "denied",
          "fileWorkbench.errors.regularFilesOnly",
        );
      return { ok: true, kind: "changed", path: command.destination };
    }
    if (command.action !== "save")
      throw new FileOperationError(
        "invalid",
        "fileWorkbench.errors.unknownWrite",
      );
    const original = await readBounded(root, command.path, FILE_TEXT_LIMIT);
    if (versionOf(original.bytes, original.stamp) !== command.version)
      throw new FileOperationError(
        "conflict",
        "fileWorkbench.errors.saveConflict",
      );
    const format = decodeText(original.bytes);
    if (format.eol === "mixed")
      throw new FileOperationError(
        "invalid",
        "fileWorkbench.errors.mixedLineEndings",
      );
    const normalized = command.text.replace(/\r\n/g, "\n");
    const bytes = Buffer.from(
      `${format.bom ? "\ufeff" : ""}${format.eol === "crlf" ? normalized.replace(/\n/g, "\r\n") : normalized}`,
    );
    if (bytes.length > FILE_TEXT_LIMIT)
      throw new FileOperationError("limit", "fileWorkbench.errors.editLimit");
    const target = await checkedPath(root, command.path);
    const temporary = join(dirname(target), `.bos-file-${randomUUID()}.tmp`);
    try {
      const handle = await open(temporary, "wx", original.mode & 0o777);
      try {
        await handle.chmod(original.mode & 0o777);
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      const latest = await readBounded(root, command.path, FILE_TEXT_LIMIT);
      if (versionOf(latest.bytes, latest.stamp) !== command.version)
        throw new FileOperationError(
          "conflict",
          "fileWorkbench.errors.saveConflictDuringWrite",
        );
      await checkedPath(root, command.path);
      await this.authorizeWrite(root, command);
      await renameReplacingFile(temporary, target);
    } finally {
      await unlink(temporary).catch(() => {});
    }
    // Read back the actual saved version; do not invent a timestamp.
    const saved = await readBounded(root, command.path, FILE_TEXT_LIMIT);
    if (!saved.bytes.equals(bytes))
      throw new FileOperationError(
        "conflict",
        "fileWorkbench.errors.saveConflictAfterWrite",
      );
    return {
      ok: true,
      kind: "changed",
      path: command.path,
      version: versionOf(saved.bytes, saved.stamp),
    };
  }
}
