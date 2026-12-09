import { z } from "zod";

/** Transport credit, separate from sampled diagnostics receipts and run IDs. */
export const agentDeliveryIdSchema = z.string().uuid();
