/** A paged transcript can prepend history after the user has sent a prompt. */
export function submissionBranchStart(
  branch: readonly { id?: string }[],
  submission: { fromLength: number; afterEntryId?: string },
): number {
  if (submission.afterEntryId === undefined) return submission.fromLength;
  const index = branch.findIndex(entry => entry.id === submission.afterEntryId);
  return index < 0 ? branch.length : index + 1;
}

/** Late SDK assistant rows can arrive after the send's history anchor. */
export function submissionHistoryCutoff(
  branch: readonly { id: string; kind: string }[],
  submission: { fromLength: number; afterEntryId?: string; replacedEntryId?: string },
  sdkHistory: boolean,
): number {
  const start = submissionBranchStart(branch, submission);
  if (!sdkHistory || submission.replacedEntryId !== undefined) return start;
  return branch.findIndex((entry, index) => index >= start && entry.kind === "user");
}
