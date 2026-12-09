import { diagnosticFailureReferenceSchema } from "./application-errors.js";
import { z } from 'zod';
import { ompModelSelectionSchema } from './omp-connections';
import { doctorAgentBudgetSchema, doctorAgentTaskProjectionSchema, doctorAgentTriageReportSchema } from './doctor-agent';
import { doctorWorkflowErrorSchema } from './doctor-workflow';
const id = z.string().uuid();
const generation = z.number().int().nonnegative();
export const doctorAgentCommandSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('prepare'), expectedTaskId: id.nullable(), expectedGeneration: generation,
    previewId: id, authorizationRevision: generation, modelSelection: ompModelSelectionSchema,
    payer: z.enum(['personal', 'approved_team']), budget: doctorAgentBudgetSchema }).strict(),
  z.object({ action: z.literal('start'), taskId: id, generation, previewId: id,
    authorizationRevision: generation, consentConfirmed: z.literal(true) }).strict(),
  z.object({ action: z.literal('cancel'), taskId: id, generation }).strict(),
]);
export type DoctorAgentCommand = z.infer<typeof doctorAgentCommandSchema>;
export const doctorAgentCommandResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), projection: doctorAgentTaskProjectionSchema }).strict(),
  z.object({ ok: z.literal(false), code: doctorWorkflowErrorSchema, diagnostic: diagnosticFailureReferenceSchema.optional() }).strict(),
]);
export type DoctorAgentCommandResult = z.infer<typeof doctorAgentCommandResultSchema>;
export const doctorAgentReportReadSchema = z.object({ caseId: id }).strict().readonly();
export type DoctorAgentReportRead = z.infer<typeof doctorAgentReportReadSchema>;
export const doctorAgentReportReadResultSchema = z.object({
  type: z.literal('report'), caseId: id, report: doctorAgentTriageReportSchema.nullable(),
  issue: z.enum(['missing', 'unavailable']).nullable(),
}).strict().readonly();
export type DoctorAgentReportReadResult = z.infer<typeof doctorAgentReportReadResultSchema>;
