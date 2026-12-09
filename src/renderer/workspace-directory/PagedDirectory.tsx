import {
  createContext,
  useContext,
  type ReactNode,
} from "react";
import type { DesktopController } from "../useDesktop";
import { WorkspaceDirectoryModel } from "./model";
import type { SdkDirectorySnapshot } from "../../shared/sdk-directory";

import { DirectoryViewport } from "./viewport";

const DirectoryContext = createContext<{
  model: WorkspaceDirectoryModel;
  projects: ReturnType<WorkspaceDirectoryModel["stateStore"]["getState"]>["projects"];
  viewport: DirectoryViewport;
  snapshot?: SdkDirectorySnapshot;
  rawSnapshot?: SdkDirectorySnapshot;
  desktop: DesktopController;
  runtimeByFeed: ReadonlyMap<string, string>;
  unavailableFeeds: ReadonlySet<string>;
  error: boolean;
} | null>(null);
export const usePagedDirectory = () => useContext(DirectoryContext);

export function DirectoryPresentation({ snapshot, children }: {
  snapshot?: SdkDirectorySnapshot;
  children: ReactNode;
}) {
  const directory = usePagedDirectory();
  return directory ? (
    <DirectoryContext.Provider value={{ ...directory, snapshot }}>{children}</DirectoryContext.Provider>
  ) : children;
}
