import type { BrowserWindow, App, CrashReporter } from 'electron';
import type { DiagnosticsRecorder } from '../diagnostics/recorder.js';
import { join } from 'node:path';
import { BoundedTextLog, observeMainConsole } from './text-log.js';
import type { DesktopEvidence } from './store.js';

export class DesktopEvidenceRuntime {
  readonly main: BoundedTextLog;
  readonly renderer: BoundedTextLog;
  readonly sdk: BoundedTextLog;
  readonly omp: BoundedTextLog;
  private restore?: () => void;
  private timer?: ReturnType<typeof setInterval>;
  private maintenance?: Promise<void>;
  private closing?: Promise<void>;
  constructor(readonly store: DesktopEvidence, private readonly onIncident: () => Promise<void> = async () => {}) {
    this.main = new BoundedTextLog(join(store.bootDirectory, 'main-console.log'), undefined, bytes => store.reserveLogBytes(bytes));
    this.renderer = new BoundedTextLog(join(store.bootDirectory, 'renderer-console.log'), undefined, bytes => store.reserveLogBytes(bytes));
    this.sdk = new BoundedTextLog(join(store.bootDirectory, 'sdk-calls.log'), 512 * 1024, bytes => store.reserveLogBytes(bytes));
    this.omp = new BoundedTextLog(join(store.bootDirectory, 'omp', 'stderr.log'), undefined, bytes => store.reserveLogBytes(bytes));
  }
  start(app: App, reporter: CrashReporter, recorder: () => DiagnosticsRecorder | undefined): void {
    this.restore = observeMainConsole(this.main);
    try {
      app.setPath('crashDumps', join(this.store.root, 'crashes'));
      reporter.start({ uploadToServer: false, compress: true, ignoreSystemCrashHandler: false, globalExtra: { appBootId: this.store.bootId, build: app.getVersion() } });
    } catch { this.main.write('crash_reporter_unavailable'); }
    // Monitor observes fatal errors without suppressing Node/Electron's default exit.
    process.on('uncaughtExceptionMonitor', this.exception);
    let expected = performance.now() + 30_000;
    this.timer = setInterval(() => {
      const actual = performance.now(), memory = process.memoryUsage();
      try {
      const metrics = app.getAppMetrics();
      recorder()?.bind({}).emit('host.health', { rssBytes: memory.rss, heapUsedBytes: memory.heapUsed,
        heapTotalBytes: memory.heapTotal, externalBytes: memory.external, eventLoopDelayMs: Math.max(0, Math.round(actual - expected)),
        rendererWorkingSetKiB: metrics.filter(metric => metric.type === 'Tab').reduce((sum, metric) => sum + metric.memory.workingSetSize, 0),
        childProcesses: metrics.length });
      } catch { this.main.write('health_sample_unavailable'); }
      expected = actual + 30_000;
      if (!this.maintenance) this.maintenance = (async () => {
        await this.flush();
        await this.store.archiveSdk().catch(() => this.main.write('sdk_archive_unavailable'));
        await this.store.maintainStorage();
      })().catch(() => this.main.write('diagnostics_capacity_partial')).finally(() => { this.maintenance = undefined; });
    }, 30_000);
    this.timer.unref();
  }
  private exception = () => { void this.store.incident('main_exception').catch(() => {}); };
  attach(window: BrowserWindow): void {
    window.webContents.on('console-message', details => {
      this.renderer.write(`${details.level}: ${details.message.slice(0, 4096)}`);
    });
    window.webContents.on('render-process-gone', (_event, details) => {
      void this.freeze('renderer_gone', details.reason).catch(() => {});
    });
    window.on('unresponsive', () => { void this.freeze('renderer_unresponsive').catch(() => {}); });
  }
  private async freeze(reason: 'renderer_gone' | 'renderer_unresponsive', detail?: string): Promise<void> {
    // The store writes its small manifest synchronously before it starts copying.
    const incident = this.store.incident(reason, detail);
    await incident; await this.onIncident();
  }
  async flush(): Promise<boolean> { return (await Promise.all([this.main.flush(), this.renderer.flush(), this.sdk.flush(), this.omp.flush()])).every(Boolean); }
  close(seal: boolean, signal?: AbortSignal): Promise<void> {
    return this.closing ??= (async () => {
      clearInterval(this.timer); process.removeListener('uncaughtExceptionMonitor', this.exception);
      this.restore?.();
      await this.maintenance;
      if (signal?.aborted) return;
      const flushed = await this.flush();
      if (signal?.aborted) return;
      await this.store.archiveSdk();
      if (seal && flushed && !signal?.aborted) await this.store.seal(signal);
    })();
  }
}
