import { formatOfflineSummary } from "../src/main/diagnostics/offline-summary.js";
// Run with the application-managed Bun, or Node with TSX. This entry never starts Electron or OMP.
// Examples:
// bun scripts/diagnostics-offline.ts --root /path/to/diagnostics --list
// bun scripts/diagnostics-offline.ts --root /path/to/diagnostics --boot <id> [--session <opaque-id>] [--name <catalogue-name>] [--cursor <cursor>] [--from <t>] [--to <t>] [--authorization-revision <rev>]
// bun scripts/diagnostics-offline.ts --root /path/to/diagnostics --export /path/to/exported-bundle.zip [--boot <id>] [--session <ref>]
// bun scripts/diagnostics-offline.ts --zip /path/to/evidence.zip --check
// bun scripts/diagnostics-offline.ts --zip /path/to/evidence.zip --summary [--markdown]
// bun scripts/diagnostics-offline.ts --zip /path/to/evidence.zip --events [--name <name>] [--cursor <c>] [--from <t>] [--to <t>]
// bun scripts/diagnostics-offline.ts --zip /path/to/evidence.zip --coverage
// bun scripts/diagnostics-offline.ts --zip /path/to/evidence.zip --snapshot [name]
// bun scripts/diagnostics-offline.ts --zip /path/to/evidence.zip --candidate-prepare [--out <candidate.json>]
// bun scripts/diagnostics-offline.ts --verify-candidate <candidate.json> --regression-artifacts <envelope.json>

const require = createRequire(import.meta.url);
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { createEvidenceBundle } from '../src/main/diagnostics/evidence-bundle';
import { EvidenceReader } from '../src/main/diagnostics/evidence-reader';
import {
  prepareCandidateFromEvidence,
  verifyCandidateLifecycle,
  readCandidateArtifactFile,
} from '../src/main/diagnostics/evidence-lifecycle';
import {
  EVIDENCE_SCHEMA_VERSION,
  EvidenceError,
  type CandidateCase,
  type CreateEvidenceBundleInput,
  type CandidateVerificationInput,
} from '../src/shared/diagnostics-evidence';
import {
  DiagnosticsError,
  validateEvent,
  validateFilter,
  exportDiagnosticsCoverage,
  type DiagnosticsEvent,
} from '../src/shared/diagnostics';
import { assertStoredBoot, assertStoredEvent } from '../src/main/diagnostics/persistence';
import { DiagnosticsReader, type DiagnosticsReadDatabase } from '../src/main/diagnostics/reader';

const ALLOWED_FLAGS = new Set([
  '--root',
  '--zip',
  '--export',
  '--list',
  '--boot',
  '--session',
  '--name',
  '--cursor',
  '--authorization-revision',
  '--from',
  '--to',
  '--limit',
  '--check',
  '--summary',
  '--markdown',
  '--events',
  '--snapshot',
  '--coverage',
  '--detail',
  '--candidate-prepare',
  '--verify-candidate',
  '--out',
  '--regression-artifacts',
]);

const BOOLEAN_FLAGS = new Set([
  '--list',
  '--check',
  '--summary',
  '--markdown',
  '--events',
  '--coverage',
  '--candidate-prepare',
]);

/** Open live or crashed diagnostics read-only, including committed WAL data. */
function openRootDatabase(dbPath: string): DiagnosticsReadDatabase {
  if (typeof Bun !== 'undefined') {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Database, constants } = require('bun:sqlite');
    const db = new Database(`${pathToFileURL(dbPath).href}?mode=ro`, constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_URI);
    return { prepare: (sql) => db.query(sql), exec: (sql) => db.exec(sql), close: () => db.close() };
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { DatabaseSync } = require('node:sqlite');
  return new DatabaseSync(dbPath, { readOnly: true });
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const flags: Record<string, string | true> = {};

  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!;
    if (!ALLOWED_FLAGS.has(flag)) {
      console.log(JSON.stringify({ schemaVersion: EVIDENCE_SCHEMA_VERSION, status: 'unavailable', issue: `Unknown argument: ${flag}` }));
      process.exitCode = 1;
      return;
    }
    if (BOOLEAN_FLAGS.has(flag)) {
      flags[flag] = true;
      continue;
    }
    // --snapshot can be boolean or value
    if (flag === '--snapshot') {
      const next = args[i + 1];
      if (next && !next.startsWith('--')) {
        flags[flag] = next;
        i++;
      } else {
        flags[flag] = true;
      }
      continue;
    }
    const val = args[++i];
    if (val === undefined || val.startsWith('--')) {
      console.log(JSON.stringify({ schemaVersion: EVIDENCE_SCHEMA_VERSION, status: 'unavailable', issue: `Missing value for ${flag}` }));
      process.exitCode = 1;
      return;
    }
    flags[flag] = val;
  }

  // Handle candidate verification
  if (flags['--verify-candidate']) {
    try {
      const candidateData = JSON.parse(readCandidateArtifactFile(String(flags['--verify-candidate'])).toString('utf8')) as CandidateCase;
      if (typeof flags['--regression-artifacts'] !== 'string') throw new EvidenceError('invalid_input', '--regression-artifacts is required');
      const envelopePath = resolve(flags['--regression-artifacts']);
      const envelope = JSON.parse(readCandidateArtifactFile(envelopePath).toString('utf8')) as CandidateVerificationInput;
      for (const key of ['preFixArtifact', 'postFixArtifact', 'evaluatorArtifact', 'auditArtifact'] as const) {
        const ref = envelope[key];
        if (ref) Object.assign(ref, { pathOrRef: resolve(dirname(envelopePath), ref.pathOrRef) });
      }
      const verified = verifyCandidateLifecycle(candidateData, envelope);

      if (flags['--out']) {
        writeFileSync(String(flags['--out']), JSON.stringify(verified, null, 2), 'utf8');
      }
      console.log(JSON.stringify({
        schemaVersion: EVIDENCE_SCHEMA_VERSION,
        status: 'verified',
        candidateId: verified.candidateId,
        stage: verified.lifecycle.stage,
        canClose: verified.lifecycle.canClose,
        verification: verified.lifecycle.verification,
      }, null, 2));
    } catch (err) {
      console.log(JSON.stringify({
        schemaVersion: EVIDENCE_SCHEMA_VERSION,
        status: 'unavailable',
        issue: err instanceof Error ? err.message : 'verification_failed',
      }));
      process.exitCode = 1;
    }
    return;
  }

  const rootPath = flags['--root'] ? String(flags['--root']) : undefined;
  const zipPath = flags['--zip'] ? String(flags['--zip']) : undefined;

  if (!rootPath && !zipPath) {
    console.log(JSON.stringify({
      schemaVersion: EVIDENCE_SCHEMA_VERSION,
      status: 'unavailable',
      issue: 'Either --zip or --root is required',
    }));
    process.exitCode = 1;
    return;
  }

  // Handle --export from root diagnostics: exports safe metadata only, no raw body, no whole-db copy
  if (flags['--export']) {
    const chosenPath = String(flags['--export']);
    if (!rootPath) {
      console.log(JSON.stringify({ schemaVersion: EVIDENCE_SCHEMA_VERSION, status: 'unavailable', issue: '--root is required for --export' }));
      process.exitCode = 1;
      return;
    }
    const dbPath = join(rootPath, 'diagnostics-v1.sqlite');
    if (!existsSync(dbPath) || !lstatSync(dbPath).isFile()) {
      console.log(JSON.stringify({ schemaVersion: EVIDENCE_SCHEMA_VERSION, status: 'unavailable', issue: 'diagnostics-v1.sqlite not found in root' }));
      process.exitCode = 1;
      return;
    }

    const db = openRootDatabase(dbPath);

    try {
      const targetBootId = flags['--boot'] ? String(flags['--boot']) : undefined;
      const bootRow: unknown = targetBootId
        ? db.prepare('SELECT * FROM boots WHERE id=?').get(targetBootId)
        : db.prepare('SELECT * FROM boots ORDER BY opened_at DESC LIMIT 1').get();

      if (!bootRow) throw new DiagnosticsError('missing', 'Target boot not found');
      assertStoredBoot(bootRow);
      const runtimeRef = 'runtime_ref' in bootRow && typeof bootRow.runtime_ref === 'string' ? bootRow.runtime_ref : 'unknown';
      const runtimeVersions = /^omp-?(\d+\.\d+\.\d+)-bun-?(\d+\.\d+\.\d+)$/.exec(runtimeRef);

      const watermark = Number(bootRow.watermark);
      const covRow: unknown = db.prepare('SELECT first_missing_seq FROM coverage WHERE boot=?').get(bootRow.id);

      const bootIssues: string[] = [];
      if (!bootRow.sealed) bootIssues.push('unsealed');
      if (Number(bootRow.purged_through) > 0) bootIssues.push('expired');
      if (bootRow.cleared) bootIssues.push('cleared');
      if (covRow && typeof covRow === 'object' && 'first_missing_seq' in covRow) {
        const missingSeq = covRow.first_missing_seq;
        if (typeof missingSeq === 'number' && missingSeq <= watermark) {
          bootIssues.push('missing');
        }
      }

      // Collect events up to confirmed watermark
      let after = Number(bootRow.purged_through);
      const sessionFilter = flags['--session'] ? String(flags['--session']) : undefined;
      const collectedEvents: DiagnosticsEvent[] = [];

      while (after < watermark) {
        const rows: unknown[] = db.prepare('SELECT seq,encoded,bytes,observed_at,session,name FROM events WHERE boot=? AND seq>? AND seq<=? ORDER BY seq LIMIT 128')
          .all(bootRow.id, after, watermark);
        if (!rows || rows.length === 0) break;
        for (const row of rows) {
          assertStoredEvent(row);
          after = Number(row.seq);
          if (sessionFilter && row.session !== sessionFilter && row.name !== 'diagnostics.loss') continue;
          const parsed = JSON.parse(row.encoded);
          validateEvent(parsed);
          collectedEvents.push(parsed);
        }
      }

      const bundleInput: CreateEvidenceBundleInput = {
        caseId: randomUUID(),
        evidenceId: randomUUID(),
        capturedAt: new Date().toISOString(),
        scope: {
          kind: sessionFilter ? 'session' : 'application',
          appBootId: bootRow.id,
          sessionRef: sessionFilter,
          watermark,
        },
        events: collectedEvents,
        issues: bootIssues,
        grants: {
          authorizationRevision: 0,
          includesNote: false,
          includesDetails: false,
          includesAttachments: false,
          includesTriage: false,
        },
        environment: {
          platform: 'unknown',
          arch: 'unknown',
          buildRef: 'build_ref' in bootRow && typeof bootRow.build_ref === 'string' ? bootRow.build_ref : 'unknown',
          runtimeRef,
          ompVersion: runtimeVersions?.[1] ?? 'unknown',
          bunVersion: runtimeVersions?.[2] ?? 'unknown',
        },
      };

      const result = await createEvidenceBundle(bundleInput);

      // Write atomically to chosenPath
      const resolvedTarget = resolve(chosenPath);
      const targetDir = dirname(resolvedTarget);
      if (!existsSync(targetDir)) {
        mkdirSync(targetDir, { recursive: true });
      }
      const tmpFile = `${resolvedTarget}.tmp.${randomUUID()}`;
      writeFileSync(tmpFile, result.zipBuffer);
      renameSync(tmpFile, resolvedTarget);

      console.log(JSON.stringify({
        schemaVersion: EVIDENCE_SCHEMA_VERSION,
        toolRuntime: typeof Bun !== 'undefined' ? `bun-${Bun.version}` : `node-${process.version}`,
        status: 'exported',
        path: resolvedTarget,
        caseId: bundleInput.caseId,
        evidenceId: bundleInput.evidenceId,
        scope: result.manifest.scope,
        coverage: result.manifest.coverage,
        appBootId: bootRow.id,
        watermark,
        issues: result.manifest.coverage.issues,
        totalEvents: collectedEvents.length,
      }, null, 2));
      return;
    } catch (err) {
      console.log(JSON.stringify({
        schemaVersion: EVIDENCE_SCHEMA_VERSION,
        status: 'unavailable',
        issue: err instanceof Error ? err.message : 'export_failed',
      }));
      process.exitCode = 1;
      return;
    } finally {
      db?.close();
    }
  }

  // Both supported runtimes share the same root catalog and boot-scoped pagination.
  if (rootPath && (flags['--list'] || flags['--boot'])) {
    let rootReader: DiagnosticsReader | undefined;
    try {
      const dbPath = join(rootPath, 'diagnostics-v1.sqlite');
      if (!existsSync(dbPath)) throw new DiagnosticsError('missing');
      if (!lstatSync(dbPath).isFile()) throw new DiagnosticsError('invalid');
      const db = openRootDatabase(dbPath);
      rootReader = new DiagnosticsReader(db);

      if (flags['--list']) {
        const rows = db.prepare('SELECT boots.*,coverage.first_missing_seq FROM boots LEFT JOIN coverage ON coverage.boot=boots.id ORDER BY opened_at DESC LIMIT 257').all();
        if (rows.length > 256) throw new DiagnosticsError('corrupt');
        const boots = rows.map((row) => {
          assertStoredBoot(row);
          const missing = 'first_missing_seq' in row ? row.first_missing_seq : undefined;
          if (missing !== null && (typeof missing !== 'number' || !Number.isSafeInteger(missing) || missing < 1 || missing > row.watermark)) {
            throw new DiagnosticsError('corrupt');
          }
          return {
            appBootId: row.id,
            openedAt: row.opened_at,
            writtenWatermark: row.watermark,
            issues: [
              ...(typeof missing === 'number' ? ['missing'] : []),
              ...(row.sealed ? [] : ['unsealed']),
              ...(Number(row.purged_through) > 0 ? ['expired'] : []),
              ...(row.cleared ? ['cleared'] : []),
            ],
          };
        });
        console.log(JSON.stringify({
          schemaVersion: 1,
          runtime: typeof Bun !== 'undefined' ? `bun-${Bun.version}` : `node-${process.versions.node}`,
          status: 'readable',
          boots,
          capabilities: ['safe-metadata-pages', 'live-wal-readonly', 'offline-wal-readonly'],
          limitations: ['No OMP business data, body authorization, export or packaged-runtime claim.'],
          ...(boots.length ? {} : { issues: ['missing'] }),
        }, null, 2));
        return;
      }

      const authRev = flags['--authorization-revision'] === undefined ? 0 : Number(flags['--authorization-revision']);
      const fromVal = flags['--from'] !== undefined ? Number(flags['--from']) : undefined;
      const toVal = flags['--to'] !== undefined ? Number(flags['--to']) : undefined;
      const filter: unknown = {
        appBootId: flags['--boot'],
        sessionId: flags['--session'],
        name: flags['--name'],
        from: fromVal,
        to: toVal,
        authorizationRevision: authRev,
      };
      validateFilter(filter);
      // The reader fixes the selected boot's watermark on first read and reuses it from the cursor.
      const page = rootReader.page({ filter, cursor: flags['--cursor'] ? String(flags['--cursor']) : undefined });
      const context = {
        schemaVersion: EVIDENCE_SCHEMA_VERSION,
        evidenceId: filter.appBootId,
        scope: { kind: 'application', appBootId: filter.appBootId, watermark: page.watermark },
        coverage: exportDiagnosticsCoverage(page.events, [...page.issues, ...(page.cursor ? ['scan_limit'] : [])]),
      };
      console.log(JSON.stringify({
        ...context,
        status: 'readable',
        issues: context.coverage.issues,
        page: { ...page, ...context, issues: context.coverage.issues },
      }, null, 2));
      return;
    } catch (error) {
      console.log(JSON.stringify({
        schemaVersion: 1,
        status: 'unavailable',
        issue: error instanceof DiagnosticsError ? error.code : 'corrupt',
      }));
      process.exitCode = 1;
      return;
    } finally {
      rootReader?.close();
    }
  }

  // General EvidenceReader path for ZIP or structured root reading
  let reader: EvidenceReader | undefined;
  try {
    const source = (zipPath || rootPath)!;
    reader = new EvidenceReader(source);

    // 1. Check
    if (flags['--check']) {
      const summary = reader.summary();
      const capabilities = reader.capabilities();
      const coverage = reader.coverage();
      const issues = [...new Set([...summary.manifest.coverage.issues, ...coverage.issues, ...coverage.coverage.issues])];
      const corrupt = issues.includes('corrupt');
      console.log(JSON.stringify({
        ...coverage,
        status: corrupt ? 'unavailable' : 'valid',
        mode: capabilities.mode,
        caseId: summary.manifest.caseId,
        evidenceId: summary.manifest.evidenceId,
        coverageStatus: corrupt ? 'unavailable' : coverage.coverage.status,
        issues,
        fileCount: summary.manifest.files.length,
        totalUncompressedBytes: summary.manifest.totalUncompressedBytes,
      }, null, 2));
      if (corrupt) process.exitCode = 1;
      return;
    }

    // 2. Summary
    if (flags['--summary']) {
      console.log(formatOfflineSummary(reader.summary(), Boolean(flags['--markdown'])));
      return;
    }

    // 3. Candidate prepare
    if (flags['--candidate-prepare']) {
      const candidate = await prepareCandidateFromEvidence(reader, {
        reporter: 'offline-maintainer-cli',
      });
      if (flags['--out']) {
        writeFileSync(String(flags['--out']), JSON.stringify(candidate, null, 2), 'utf8');
      }
      console.log(JSON.stringify(candidate, null, 2));
      return;
    }

    // 4. Coverage
    if (flags['--coverage']) {
      const cov = reader.coverage();
      console.log(JSON.stringify({
        ...cov,
        status: 'readable',
      }, null, 2));
      return;
    }

    // 5. Snapshot
    if (flags['--snapshot']) {
      const snapName = flags['--snapshot'] === true ? undefined : String(flags['--snapshot']);
      const snap = reader.snapshot(snapName);
      console.log(JSON.stringify({
        schemaVersion: EVIDENCE_SCHEMA_VERSION,
        status: snap.status === 'ready' ? 'readable' : snap.status,
        snapshot: snap,
      }, null, 2));
      return;
    }

    // 6. Detail
    if (flags['--detail']) {
      const detId = String(flags['--detail']);
      const det = reader.detail(detId);
      console.log(JSON.stringify({
        schemaVersion: EVIDENCE_SCHEMA_VERSION,
        status: det.issue ?? 'readable',
        detail: det,
      }, null, 2));
      return;
    }

    // 7. Events query
    const filterName = flags['--name'] ? String(flags['--name']) : undefined;
    const filterSession = flags['--session'] ? String(flags['--session']) : undefined;
    const filterBoot = flags['--boot'] ? String(flags['--boot']) : undefined;
    const filterCursor = flags['--cursor'] ? String(flags['--cursor']) : undefined;
    const filterLimit = flags['--limit'] ? Number(flags['--limit']) : 100;
    const filterFrom = flags['--from'] ? Number(flags['--from']) : undefined;
    const filterTo = flags['--to'] ? Number(flags['--to']) : undefined;
    const authRevision = flags['--authorization-revision'] ? Number(flags['--authorization-revision']) : undefined;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const page = reader.events({
      filter: {
        name: filterName as unknown as undefined,
        sessionId: filterSession,
        appBootId: filterBoot,
        from: filterFrom,
        to: filterTo,
        authorizationRevision: authRevision,
      },
      cursor: filterCursor,
      limit: filterLimit,
    });

    console.log(JSON.stringify({
      schemaVersion: EVIDENCE_SCHEMA_VERSION,
      status: 'readable',
      page,
    }, null, 2));
  } catch (error) {
    const issue = error instanceof EvidenceError
      ? error.code
      : error instanceof DiagnosticsError
        ? error.code
        : error instanceof Error
          ? error.message
          : 'unknown';
    console.log(JSON.stringify({
      schemaVersion: EVIDENCE_SCHEMA_VERSION,
      status: 'unavailable',
      issue,
    }, null, 2));
    process.exitCode = 1;
  } finally {
    reader?.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
