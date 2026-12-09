import { queryOptions } from "@tanstack/react-query";
import type {
  FileSuggestion,
  ProjectFileResource,
  ProjectFilePreview,
  ReviewCommand,
  ReviewResult,
} from "../../shared/review";
import {
  projectFilePreviewSchema,
  projectFileReferencesSchema,
} from "../../shared/review";

export type { ProjectFileResource } from "../../shared/review";

/** Read-only capability; no restore, open-file, or execution commands. */
export interface ProjectFileReads {
  review(command: Extract<ReviewCommand, { action: "suggestFiles" | "listDirectory" | "readWorkspaceFile" | "validateWorkspaceFileReferences" | "revealFile" }>): Promise<ReviewResult>;
  suggestProjectFiles?(cwd: string, path?: string): Promise<FileSuggestion[]>;
  readProjectFilePreview?(cwd: string, path: string): Promise<ProjectFilePreview>;
}

export const projectFileKeys = {
  listing: (resource: ProjectFileResource | null, path: string) => ["project-files", resource, path] as const,
  preview: (resource: ProjectFileResource | null, path: string | null) =>
    ["project-file-preview", resource, path] as const,
  references: (resource: ProjectFileResource | null, paths: readonly string[]) =>
    ["project-file-references", resource, paths] as const,
};

async function readProjectFiles(
  reads: ProjectFileReads,
  resource: ProjectFileResource | null,
  path: string,
): Promise<FileSuggestion[] | null> {
  // enabled only gates automatic observation; refetch/fetchQuery can still call us.
  if (!resource) return null;
  if (!resource.hasWorkspace) return [];
  if (!resource.sessionId) {
    if (!reads.suggestProjectFiles)
      throw new Error("Project file suggestions are unavailable");
    return reads.suggestProjectFiles(resource.cwd, path);
  }
  const reply = await reads.review({
    action: "listDirectory",
    sessionId: resource.sessionId,
    path,
  });
  if (!("suggestions" in reply)) throw new Error("Unexpected project files reply");
  return reply.suggestions;
}

export function projectFilesQueryOptions(
  reads: ProjectFileReads,
  resource: ProjectFileResource | null,
  path = "",
) {
  return queryOptions({
    queryKey: projectFileKeys.listing(resource, path),
    queryFn: () => readProjectFiles(reads, resource, path),
    enabled: resource !== null,
    networkMode: "always",
    gcTime: 0,
  });
}

async function readProjectFilePreview(
  reads: ProjectFileReads,
  resource: ProjectFileResource | null,
  path: string | null,
): Promise<ProjectFilePreview | null> {
  if (!resource || !path || !resource.hasWorkspace)
    return null;
  if (!resource.sessionId) {
    if (!reads.readProjectFilePreview)
      throw new Error("Project file previews are unavailable");
    return reads.readProjectFilePreview(resource.cwd, path);
  }
  const reply = await reads.review({
    action: "readWorkspaceFile",
    sessionId: resource.sessionId,
    path,
  });
  const preview = projectFilePreviewSchema.safeParse(reply);
  if (!preview.success || preview.data.path !== path)
    throw new Error("Unexpected project file preview reply");
  return preview.data;
}

export function projectFilePreviewQueryOptions(
  reads: ProjectFileReads,
  resource: ProjectFileResource | null,
  path: string | null,
) {
  return queryOptions({
    queryKey: projectFileKeys.preview(resource, path),
    queryFn: ({ signal }) => {
      signal.throwIfAborted();
      return readProjectFilePreview(reads, resource, path);
    },
    enabled:
      !!resource?.hasWorkspace &&
      path !== null &&
      (!!resource.sessionId || !!reads.readProjectFilePreview),
    networkMode: "always",
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
}

async function readProjectFileReferences(
  reads: ProjectFileReads,
  resource: ProjectFileResource | null,
  paths: readonly string[],
): Promise<string[]> {
  if (!resource || !resource.hasWorkspace || !resource.sessionId || !paths.length)
    return [];
  const reply = await reads.review({
    action: "validateWorkspaceFileReferences",
    sessionId: resource.sessionId,
    paths: [...paths],
  });
  const result = projectFileReferencesSchema.safeParse(reply);
  if (!result.success || result.data.paths.some((path) => !paths.includes(path)))
    throw new Error("Unexpected project file references reply");
  return result.data.paths;
}

export function projectFileReferencesQueryOptions(
  reads: ProjectFileReads,
  resource: ProjectFileResource | null,
  paths: readonly string[],
) {
  return queryOptions({
    queryKey: projectFileKeys.references(resource, paths),
    queryFn: ({ signal }) => {
      signal.throwIfAborted();
      return readProjectFileReferences(reads, resource, paths);
    },
    enabled:
      !!resource?.hasWorkspace &&
      !!resource.sessionId &&
      paths.length > 0,
    networkMode: "always",
    retry: false,
    staleTime: 10_000,
    gcTime: 10_000,
  });
}
