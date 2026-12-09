interface DesktopStartupReads {
  health(): Promise<unknown>;
  workspace(): Promise<unknown>;
  state(): Promise<unknown>;
  config(): Promise<unknown>;
  experts(): Promise<unknown>;
  orchestration(): Promise<unknown>;
  scheduled(): Promise<unknown>;
  auth(): Promise<unknown>;
  notifications(): Promise<unknown>;
  failure(error: unknown): void;
}

export async function loadDesktopStartup(reads: DesktopStartupReads): Promise<void> {
  const { workspace, failure, ...backgroundReads } = reads;
  await workspace();
  for (const read of Object.values(backgroundReads))
    void read().catch(failure);
}
