import {mkdir, realpath} from "node:fs/promises";
import type {NamedProject} from "../../shared/workspace";
import type {SdkFeed} from "./feeds";
import {prepareChatWorkspace} from "../omp/chat-runtime";
import type {OmpSessionIndexStore, OmpSessionRecord} from "../omp/session-index";

/** SDK membership selects an execution record, never a shared Chat workspace. */
export async function prepareSdkConversationWorkspace(options: {
  sessionId: string;
  record?: OmpSessionRecord;
  feed: SdkFeed;
  workspaceRoot: string;
  chatSessionRoot?: string;
  projects: readonly NamedProject[];
  index: OmpSessionIndexStore;
}): Promise<string> {
  const {record, feed, workspaceRoot, chatSessionRoot, projects, index, sessionId} = options;
  if ((record?.kind ?? (feed.chat_work === 1 ? "chat" : "work")) !== "chat") {
    const cwd = record?.cwd ?? projects.find(project => project.id === feed.project_id)?.cwd ?? workspaceRoot;
    if (cwd === workspaceRoot) await mkdir(cwd, {recursive: true, mode: 0o700});
    return cwd;
  }
  if (!chatSessionRoot) throw new Error("Chat private directory identity unavailable");
  const {cwd} = await prepareChatWorkspace(chatSessionRoot, sessionId);
  const canonical = (path: string) => realpath(path).catch(() => path);
  const previous = record ? await canonical(record.cwd) : undefined;
  const importedRoots = await Promise.all([workspaceRoot, ...projects.flatMap(project => project.cwd ? [project.cwd] : [])].map(canonical));
  // Only restore the former SDK adoption roots, preserving all original files.
  // A different external directory remains an identity error.
  if (record && previous !== cwd && !importedRoots.includes(previous!))
    throw new Error("Chat private workspace does not match its session");
  if (record && record.cwd !== cwd)
    await index.repairSdkChatWorkspace(sessionId, chatSessionRoot, record.cwd);
  return cwd;
}
