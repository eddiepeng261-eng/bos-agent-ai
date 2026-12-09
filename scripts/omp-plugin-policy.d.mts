export function managedPluginPolicy(options: {
  profile: string;
  taskDepth: number;
  parentTaskPrefix?: string;
}): { allowOptionalPlugins: boolean };
export function withManagedPluginScope<T>(
  options: { profile: string; taskDepth: number; parentTaskPrefix?: string },
  callback: () => T,
): T;
export function optionalPluginsAllowed(): boolean;
export function allowedExtensionPath(path: string): boolean;
export function filterPrepared<T>(options: T): T;
