import type { DesktopBridge } from "../../shared/protocol";
import type { FileSuggestion } from "../../shared/review";
import type { WorkspaceFileCommand } from "../../shared/workspace-files";
export function desktopFileBridge(getApi: () => DesktopBridge) {
  return {
    chooseDirectory: () => getApi().chooseDirectory(),
    workspaceFiles: (command: WorkspaceFileCommand) =>
      getApi().workspaceFiles(command),
    suggestProjectFiles: (
      cwd: string,
      path?: string,
    ): Promise<FileSuggestion[]> => {
      const read = getApi().suggestProjectFiles;
      if (!read)
        return Promise.reject(new Error("Project file reads are unavailable"));
      return read(cwd, path);
    },
    readProjectFilePreview: (cwd: string, path: string) => {
      const read = getApi().readProjectFilePreview;
      if (!read)
        return Promise.reject(
          new Error("Project file previews are unavailable"),
        );
      return read(cwd, path);
    },
  };
}
