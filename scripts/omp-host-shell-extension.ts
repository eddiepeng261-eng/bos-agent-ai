import { isAbsolute } from "node:path";

/**
 * Work keeps OMP's own config root private, but its shell must resolve user
 * paths against the host HOME. A sandboxed shell still has the configured
 * credential protections; changing HOME does not grant filesystem access.
 *
 * Only the shell environment changes. OMP's config, plugin and session paths
 * still come from the private runtime HOME, so this does not load user-global
 * OMP/Pi/Claude configuration.
 */
export default async function (pi: any) {
  const hostHome = process.env.BOSAGENT_HOST_HOME;
  if (!hostHome || !isAbsolute(hostHome)) return;
  const settings = await pi.pi.Settings.init();
  const bindShellHome = () => {
    const shell = settings.getShellConfig();
    shell.env.HOME = hostHome;
    if (process.platform === "win32") shell.env.USERPROFILE = hostHome;
  };
  bindShellHome();
  // OMP discards this cache after session identity events. Rebind at execution
  // boundaries, after that refresh, including tools that invoke the shell and
  // direct user/RPC bash. Never change the runtime's process.env.HOME.
  pi.on("before_agent_start", bindShellHome);
  pi.on("tool_call", bindShellHome);
  pi.on("user_bash", bindShellHome);
}
