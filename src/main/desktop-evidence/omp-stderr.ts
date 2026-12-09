import { safeConsoleText, type BoundedTextLog } from './text-log.js';

/** Identity precedes bounded content, so omission/redaction does not erase correlation. */
export function ompStderrObserver(log: Pick<BoundedTextLog, 'write'>) {
  return (sessionRef: string, text: string, processGenerationRef: string): void => {
    log.write(`session=${sessionRef} process=${processGenerationRef} ${safeConsoleText([text]).slice(0, 3800)}`);
  };
}
