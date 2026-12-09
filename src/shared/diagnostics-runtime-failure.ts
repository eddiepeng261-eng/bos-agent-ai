import { DiagnosticsError, isDiagnosticsId, captureDiagnosticsSource, type DiagnosticsSource } from './diagnostics.js';
import { z } from 'zod';
import { DIAGNOSTIC_ERROR_CODES, DIAGNOSTIC_ERROR_NAMES, DIAGNOSTIC_FAILURE_REASONS, type DiagnosticErrorFact, type DiagnosticFailureReason } from './diagnostics-failure.js';
import { diagnosticToolFailureSchema, type DiagnosticToolFailure } from './diagnostics-tool-failure.js';
import { modelVerificationDiagnosticsSchema, modelOperationDiagnosticsSchema, type ModelOperationDiagnostics, type ModelVerificationDiagnostics } from './model-verification-diagnostics.js';

export interface RuntimeFailureFields {
  readonly boundary: 'model' | 'tool' | 'subagent' | 'transport' | 'process';
  readonly outcome: 'failed' | 'cancelled'; readonly reasonCode: DiagnosticFailureReason;
  readonly httpStatus?: number; readonly source?: DiagnosticsSource;
  readonly errorChain?: readonly DiagnosticErrorFact[];
  readonly messageRef?: string; readonly toolCallId?: string; readonly commandId?: string;
  readonly tool?: DiagnosticToolFailure;
  readonly verification?: ModelVerificationDiagnostics;
  readonly modelOperation?: ModelOperationDiagnostics;
}

/** The caller validates source using the same shared provenance contract. */
export function validateRuntimeFailure(value: Record<string, unknown>): void {
  const allowed = ['boundary', 'outcome', 'reasonCode', 'httpStatus', 'source', 'errorChain', 'messageRef', 'toolCallId', 'commandId', 'tool', 'verification', 'modelOperation'];
  if (Object.keys(value).some(key => !allowed.includes(key)) ||
    !['model', 'tool', 'subagent', 'transport', 'process'].includes(value.boundary as string) ||
    !['failed', 'cancelled'].includes(value.outcome as string) ||
    !DIAGNOSTIC_FAILURE_REASONS.includes(value.reasonCode as DiagnosticFailureReason) ||
    (value.httpStatus !== undefined && (!Number.isInteger(value.httpStatus) || Number(value.httpStatus) < 400 || Number(value.httpStatus) > 599)) ||
    (value.errorChain !== undefined && !runtimeErrorChainSchema.safeParse(value.errorChain).success) ||
    ['messageRef', 'toolCallId', 'commandId'].some(key => value[key] !== undefined && !isDiagnosticsId(value[key])) ||
    (value.tool !== undefined && (value.boundary !== 'tool' || !diagnosticToolFailureSchema.safeParse(value.tool).success)) ||
    (value.modelOperation !== undefined && (value.boundary !== 'model' || !modelOperationDiagnosticsSchema.safeParse(value.modelOperation).success)) ||
    (value.verification !== undefined && (value.boundary !== 'model' || !modelVerificationDiagnosticsSchema.safeParse(value.verification).success))) {
    throw new DiagnosticsError('invalid');
  }
}

const runtimeErrorChainSchema = z.array(z.strictObject({ name: z.enum(DIAGNOSTIC_ERROR_NAMES).optional(), code: z.enum(DIAGNOSTIC_ERROR_CODES).optional() }).refine(value => value.name !== undefined || value.code !== undefined)).max(5);

export function encodeRuntimeFailure(f: RuntimeFailureFields): Record<string, unknown> {
  return { boundary: f.boundary, outcome: f.outcome, reasonCode: f.reasonCode,
    ...(f.httpStatus !== undefined ? { httpStatus: f.httpStatus } : {}),
    ...(f.errorChain ? { errorChain: f.errorChain } : {}),
    ...(f.source ? { source: captureDiagnosticsSource(f.source) } : {}),
    ...(f.messageRef ? { messageRef: f.messageRef } : {}),
    ...(f.toolCallId ? { toolCallId: f.toolCallId } : {}),
    ...(f.commandId ? { commandId: f.commandId } : {}),
    ...(f.tool ? { tool: diagnosticToolFailureSchema.parse(f.tool) } : {}),
    ...(f.modelOperation ? { modelOperation: modelOperationDiagnosticsSchema.parse(f.modelOperation) } : {}),
    ...(f.verification ? { verification: modelVerificationDiagnosticsSchema.parse(f.verification) } : {}) };
}
