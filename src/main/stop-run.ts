export async function stopOmpRunBeforeBrowserCleanup(
  stopOmp: () => Promise<void>,
  cleanupBrowser?: () => Promise<void>,
): Promise<void> {
  try {
    await stopOmp();
  } finally {
    void cleanupBrowser?.().catch(() => undefined);
  }
}
