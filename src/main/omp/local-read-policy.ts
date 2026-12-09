/**
 * Reads are deliberately not narrowed by path. Any process running as the user
 * can already open these files, so an application allowlist only made the agent
 * blind to its own product state. The OS boundary keeps writes allow-only and
 * limits network; it is not a read boundary.
 */
export const LOCAL_FILE_READ_POLICY = `Local file access:
Reads are not restricted by the application sandbox: ordinary files anywhere on this Mac are readable, subject to operating-system permissions. That includes BosAgent's own session history, other sessions' transcripts and application data, and credential stores such as keychains, SSH/GPG keys, cloud and CLI credentials and browser profiles. The process boundary still limits writes and network, and tool approval does not change it.
Secrets are reachable, so open them only when the task needs them and never copy credentials into replies, files, logs or commits.
If a tool reports EPERM/EACCES or Operation not permitted, report the actual failed operation. That error alone does not identify macOS TCC, and neither implies an empty directory. Do not claim that Terminal or Full Disk Access authorization is the fix without confirming the responsible process and cause. Do not switch tools to bypass an access denial.`;

/** Whether the process sandbox still narrows reads by path. macOS keeps writes
 *  and network only; other backends keep their read allowlist. The reviewer
 *  receives this so it stops treating readable internal data as an extra
 *  permission the user has to grant again. */
export const LOCAL_READS_UNRESTRICTED = process.platform === "darwin";
