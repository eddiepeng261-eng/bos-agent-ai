import type { WorkspaceCommand } from "../../shared/workspace";
import { usePagedDirectory } from "../workspace-directory/PagedDirectory";

type Reorder = Extract<WorkspaceCommand, { action: "reorderSdkWorkProjects" }>;
type Move = (source: string, target: string, position: "before" | "after") => void;

export function useWorkProjectMove(
  sdk: boolean,
  localMove?: Move,
  reorder?: (command: Reorder) => Promise<unknown>,
) {
  const directory = usePagedDirectory();
  const token = directory?.snapshot?.mode === 2 ? directory.snapshot.token : undefined;
  const page = directory?.projects;
  if (!sdk) return { canMove: () => !!localMove, move: localMove };
  const canMove = (id: string) => !!(token && reorder && page && !page.pending &&
    !page.error && page.firstPageIds.length > 1 && page.firstPageIds.includes(id));
  const move: Move | undefined = token && reorder && directory
    ? (source, target, position) => {
        void directory.model.reorderProjects(token, source, target, position, orderedProjectIds =>
          reorder({ action: "reorderSdkWorkProjects", chatWork: 2, token, orderedProjectIds }),
        );
      }
    : undefined;
  return { canMove, move };
}
