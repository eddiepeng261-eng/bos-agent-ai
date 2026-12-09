/** Shared admission across pending facts, captured snapshots and queued sends. */
export class SubagentBudgetPool {
  private bytes = 0;
  private records = 0;
  constructor(private readonly byteLimit = 16 * 1024 * 1024, private readonly recordLimit = 2048) {}
  account(byteLimit = 2 * 1024 * 1024, recordLimit = 256): SubagentBudget {
    return new SubagentBudget(this, byteLimit, recordLimit);
  }
  change(bytes: number, records: number): boolean {
    if (this.bytes + bytes < 0 || this.records + records < 0 || this.bytes + bytes > this.byteLimit || this.records + records > this.recordLimit) return false;
    this.bytes += bytes; this.records += records; return true;
  }
}

export class SubagentBudget {
  private bytes = 0;
  private records = 0;
  constructor(private readonly pool: SubagentBudgetPool, private readonly byteLimit: number, private readonly recordLimit: number) {}
  change(bytes: number, records = 0): boolean {
    if (this.bytes + bytes < 0 || this.records + records < 0 || this.bytes + bytes > this.byteLimit || this.records + records > this.recordLimit || !this.pool.change(bytes, records)) return false;
    this.bytes += bytes; this.records += records; return true;
  }
}
