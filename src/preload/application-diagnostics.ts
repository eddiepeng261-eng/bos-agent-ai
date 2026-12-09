import { ipcRenderer } from 'electron';
import { IPC_CHANNELS } from '../shared/channels.js';
import { applicationFailuresReadSchema, applicationFailuresResultSchema, applicationFailureReportSchema, type ApplicationDiagnosticsBridge } from '../shared/application-diagnostics.js';
import { diagnosticFailureReferenceSchema } from '../shared/application-errors.js';
import { rendererPhoneTurnSchema } from '../shared/phone-turn-diagnostics.js';

export const applicationDiagnosticsBridge: ApplicationDiagnosticsBridge = {
  diagnosticsPhoneTurn: observation => {
    const parsed = rendererPhoneTurnSchema.safeParse(observation);
    if (parsed.success) void ipcRenderer.invoke(IPC_CHANNELS.diagnosticsPhoneTurn, parsed.data).catch(() => {});
  },
  readApplicationFailures: async request => applicationFailuresResultSchema.parse(await ipcRenderer.invoke(
    IPC_CHANNELS.applicationFailures, applicationFailuresReadSchema.parse(request))),
  reportApplicationFailure: async request => diagnosticFailureReferenceSchema.parse(await ipcRenderer.invoke(
    IPC_CHANNELS.applicationFailureReport, applicationFailureReportSchema.parse(request))),
};
