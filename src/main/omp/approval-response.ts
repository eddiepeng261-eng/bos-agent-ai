/** Value used when Main automatically acknowledges an OMP approval request.
 * Worker approvals are projected as generic confirmations because their native
 * child tool id must not cross into the root Agent state. */
export function automaticApprovalValue(hasProjectedTool: boolean): string | boolean {
  return hasProjectedTool ? "allow-once" : true;
}
