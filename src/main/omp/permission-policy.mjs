/**
 * The CLI owns tool construction. Normal sessions keep OMP's explicit
 * approval gate, and Ask/Plan are constrained to built-in read-only tools
 * with extension discovery disabled. Codex Full access is the explicit
 * exception and uses OMP's unrestricted approval mode.
 */
export function ompPermissionArgs(
  profile,
  kind = "work",
  sandboxMode = "workspace-write",
  figmaReadTool = false,
  referenceTool = false,
  memoryTool = false,
  autoTitle = false,
) {
  if (profile !== "default" && profile !== "ask" && profile !== "plan") {
    throw new Error("invalid OMP permission profile");
  }
  if (
    sandboxMode !== "read-only" &&
    sandboxMode !== "workspace-write" &&
    sandboxMode !== "danger-full-access"
  ) {
    throw new Error("invalid OMP sandbox mode");
  }
  const args = [
    "--mode",
    "rpc-ui",
    "--approval-mode",
    sandboxMode === "danger-full-access" ? "yolo" : "always-ask",
  ];
  if (kind === "chat") {
    if (profile !== "ask") throw new Error("Chat sessions must use Ask");
    return [
      ...args,
      "--no-tools",
      "--tools",
      "generate_image,create_work_task,draft_scheduled_task,deliver_resources" + (memoryTool ? ",manage_user_memory" : "") + (referenceTool ? ",read_conversation_reference" : ""),
      "--no-extensions",
      "--no-skills",
      "--no-rules",
      "--no-lsp",
      ...(autoTitle ? [] : ["--no-title"]),
      "--no-prewalk",
      "--no-pty",
    ];
  }
  if (profile === "ask" || profile === "plan") {
    args.push("--tools", "read,grep,glob,deliver_resources" + (figmaReadTool ? ",figma_read_design" : "") + (referenceTool ? ",read_conversation_reference" : ""), "--no-extensions");
  }
  return args;
}
