import { DIAGNOSTIC_ERROR_CODES, DIAGNOSTIC_ERROR_NAMES } from '../../shared/diagnostics-failure.js';

/** Reconstruct only bounded, allowlisted cause facts from a worker; never copy its messages or stacks. */
export function workerFailureCause(facts: unknown): Error | undefined {
  if (!Array.isArray(facts)) return undefined;
  let cause: Error | undefined;
  for (const fact of facts.slice(0, 5).reverse()) {
    if (!fact || typeof fact !== 'object') continue;
    const name = DIAGNOSTIC_ERROR_NAMES.find(name => name === fact.name);
    const code = DIAGNOSTIC_ERROR_CODES.find(code => code === fact.code);
    if (!name && !code) continue;
    cause = Object.assign(new Error('Worker operation failed', { cause }), { name: name ?? 'Error', ...(code ? { code } : {}) });
  }
  return cause;
}
