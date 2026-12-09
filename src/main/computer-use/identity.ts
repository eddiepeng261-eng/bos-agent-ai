import { z } from "zod";
import {
  computerUseIdentitySchema,
  ComputerUseError,
  type ComputerUseIdentity,
} from "../../shared/computer-use";

export type BrowserRunIdentity = ComputerUseIdentity & {
  role: "root";
  runId: string;
  connectionId: string;
};
export const browserRunIdentitySchema = computerUseIdentitySchema
  .extend({
    role: z.literal("root"),
    mode: z.literal("agent"),
    runId: z.string().uuid(),
    connectionId: z.string().uuid(),
  })
  .strict();

export function assertBrowserIdentity(
  candidate: unknown,
  current: BrowserRunIdentity | null,
): asserts candidate is BrowserRunIdentity {
  const result = browserRunIdentitySchema.safeParse(candidate);
  if (!result.success || !current)
    throw new ComputerUseError("MODE_DENIED", "当前会话没有浏览器自动控制权。");
  const identity = result.data;
  for (const key of [
    "sessionId",
    "runId",
    "connectionId",
    "generation",
    "role",
    "mode",
    "sourceCwd",
    "executionCwd",
  ] as const) {
    if (identity[key] !== current[key])
      throw new ComputerUseError("CANCELLED", "浏览器运行身份已失效。");
  }
}
