import { z } from 'zod';
export const diagnosticsPublicationRefSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/);
export const rendererReceiptSchema = z.object({
  publicationRef: diagnosticsPublicationRefSchema.optional(), decision: z.enum(['adopted', 'duplicate', 'stale', 'removed', 'lifetime_rejected', 'schema_rejected']),
  sequence: z.number().int().nonnegative().safe(),
  transitionKind: z.enum(['initial', 'terminal', 'queue', 'approval', 'tool', 'batch_progress']),
  batchCount: z.number().int().min(1).max(1_000_000).optional(),
  reasonCode: z.enum(['duplicate_json', 'stale_sequence', 'tombstone', 'lifetime_gate', 'schema_mismatch', 'unconfirmed_publication']).optional(),
}).strict().readonly();
export type RendererReceiptInput = z.infer<typeof rendererReceiptSchema>;
export const rendererHelloSchema = z.object({ sourceInstanceId: z.string().uuid() }).strict();
export const rendererReceiptEnvelopeSchema = z.object({ sourceInstanceId: z.string().uuid(), receipt: rendererReceiptSchema }).strict();

export const rendererQueueInteractionSchema = z.object({
  sessionId: z.string().uuid(),
  queueId: z.string().min(1).max(100),
  queueRevision: z.number().int().nonnegative().safe(),
  runId: z.string().uuid().nullable(),
  generation: z.number().int().nonnegative().safe(),
  interaction: z.enum(['availability', 'click']),
  availability: z.enum(['enabled', 'disabled']).optional(),
  reasonCode: z.enum([
    'read_only', 'sending', 'not_busy', 'stopping', 'stopped',
    'not_withdrawable', 'clicked',
  ]).optional(),
}).strict().superRefine((value, context) => {
  if (value.interaction === 'availability') {
    if (!value.availability || (value.availability === 'disabled' && !value.reasonCode) || value.reasonCode === 'clicked')
      context.addIssue({ code: 'custom', message: 'invalid availability observation' });
  } else if (value.availability !== undefined || value.reasonCode !== 'clicked') {
    context.addIssue({ code: 'custom', message: 'invalid click observation' });
  }
}).readonly();

export type RendererQueueInteractionInput = z.infer<typeof rendererQueueInteractionSchema>;
export const rendererQueueInteractionEnvelopeSchema = z.object({
  sourceInstanceId: z.string().uuid(),
  observation: rendererQueueInteractionSchema,
}).strict();
