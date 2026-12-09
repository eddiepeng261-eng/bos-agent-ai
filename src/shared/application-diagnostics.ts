import { z } from 'zod';
import { diagnosticFailureReferenceSchema } from './application-errors.js';
import { DIAGNOSTIC_ERROR_CODES, DIAGNOSTIC_ERROR_NAMES, DIAGNOSTIC_FAILURE_REASONS } from './diagnostics-failure.js';
import { sharedDiagnosticsReadSchema, sharedDiagnosticsResultSchema } from './diagnostics-ui.js';
import type { RendererPhoneTurn } from './phone-turn-diagnostics.js';

export const applicationFailuresReadSchema = sharedDiagnosticsReadSchema.transform((value, ctx) => {
  if (value.action === 'failures') return value;
  ctx.addIssue({ code: 'custom', message: 'Only application failures are available here' }); return z.NEVER;
});
export const applicationFailuresResultSchema = sharedDiagnosticsResultSchema.transform((value, ctx) => {
  if (value.action === 'failures') return value;
  ctx.addIssue({ code: 'custom', message: 'Invalid application failures result' }); return z.NEVER;
});
export const applicationFailureReportSchema = z.object({
  origin: z.enum(['renderer', 'preload']), cancelled: z.boolean(),
  reasonCode: z.enum(DIAGNOSTIC_FAILURE_REASONS),
  httpStatus: z.number().int().min(400).max(599).optional(),
  errorChain: z.array(z.object({ name: z.enum(DIAGNOSTIC_ERROR_NAMES).optional(), code: z.enum(DIAGNOSTIC_ERROR_CODES).optional() }).strict()).max(5).readonly(),
}).strict().readonly();
export type ApplicationFailureReport = z.infer<typeof applicationFailureReportSchema>;
export type ApplicationDiagnosticsBridge = {
  diagnosticsPhoneTurn?(observation: RendererPhoneTurn): void;
  readApplicationFailures(request: z.input<typeof applicationFailuresReadSchema> & { action: 'failures' }): Promise<z.output<typeof applicationFailuresResultSchema>>;
  reportApplicationFailure(request: ApplicationFailureReport): Promise<z.infer<typeof diagnosticFailureReferenceSchema>>;
};
