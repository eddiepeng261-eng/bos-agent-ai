import { z } from 'zod';
import { classifyDiagnosticFailure, type DiagnosticFailureReason } from './diagnostics-failure.js';

const toolNames = ['bash', 'read', 'write', 'edit', 'eval', 'computer', 'browser', 'grep', 'find', 'glob', 'task', 'generate_image', 'other'] as const;
const errorCodes = ['EACCES', 'EPERM', 'ENOENT', 'ENOSPC', 'EROFS', 'EEXIST', 'EISDIR', 'ENOTDIR', 'EMFILE', 'ENFILE', 'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE'] as const;
const programs = ['command', 'cat', 'textutil', 'python', 'python3', 'pandoc', 'libreoffice', 'soffice', 'cupsfilter', 'wkhtmltopdf', 'node', 'bun', 'git', 'npm', 'yarn'] as const;
export const diagnosticToolInvocationSchema = z.strictObject({
  name: z.enum(toolNames), programHints: z.array(z.enum(programs)).max(8), commandSampleTruncated: z.boolean(),
});
export type DiagnosticToolInvocation = Readonly<z.infer<typeof diagnosticToolInvocationSchema>>;
const outputPatterns = [
  ['permission_denied', /permission denied|(?:do not|don['’]t|does not|doesn['’]t) have permission|没有(?:写入)?权限|无(?:写入)?权限/i],
  ['operation_not_permitted', /operation not permitted/i],
  ['file_write_failed', /error writing|cannot write|can't write|could not (?:write|create)|无法(?:写入|创建)/i],
  ['read_only_filesystem', /read.only file system|只读文件系统/i],
  ['disk_full', /no space left on device|disk (?:is )?full|磁盘空间不足/i],
  ['command_not_found', /command not found|is not recognized as an internal or external command/i],
  ['file_not_found', /no such file or directory|file not found|找不到(?:指定的)?文件/i],
  ['sandbox_denied', /sandbox(?:-exec)?:[^\n]{0,160}deny|sandbox violation/i],
  ['conversion_failed', /conversion failed|error converting|无法转换|转换失败/i],
  ['timeout', /command timed out|operation timed out/i],
  ['script_error', /traceback \(most recent call last\)|(?:ModuleNotFoundError|ImportError|SyntaxError|IndentationError|NameError):|syntax error near unexpected token|(?:^|\n)usage:/i],
  ['image_model_unsupported', /does not support image generation|not supported for image generation|不支持(?:生成图片|生图)/i],
  ['image_api_unavailable', /image generation API is not integrated|生图接口尚未接入/i],
  ['image_reference_unsupported', /does not accept reference images|不接受参考图/i],
  ['image_no_images', /returned no (?:usable )?images/i],
  ['image_authentication', /出图失败：API Key 无效或未配置/],
  ['image_quota_or_rate_limit', /出图失败：账户额度不足或请求过于频繁/],
  ['image_retry_notice', /出图已经失败。不要再次调用 generate_image/],
] as const;

export const diagnosticToolFailureSchema = z.strictObject({
  name: z.enum(toolNames),
  httpStatus: z.number().int().min(400).max(599).optional(),
  exitCode: z.number().int().min(-2147483648).max(2147483647).optional(),
  durationMs: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  timedOut: z.boolean().optional(),
  signal: z.enum(['SIGTERM', 'SIGKILL', 'SIGINT', 'SIGABRT', 'SIGSEGV', 'SIGPIPE']).optional(),
  errorCode: z.enum(errorCodes).optional(),
  outputSignals: z.array(z.enum(outputPatterns.map(([name]) => name))).max(outputPatterns.length),
  outputTruncated: z.boolean(),
  invocation: diagnosticToolInvocationSchema.optional(),
});
export type DiagnosticToolFailure = Readonly<z.infer<typeof diagnosticToolFailureSchema>>;

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function imageToolName(name: unknown, args?: unknown, result?: unknown): unknown {
  const xdev = object(object(object(result).details).xdev);
  return name === 'write' && (object(args).path === 'xd://generate_image' || xdev.tool === 'generate_image') ? 'generate_image' : name;
}

/** Static hints, not execution claims. Do not retain arguments, shell scripts,
 * filenames or custom executable names. Sample only the first 8 Ki units. */
export function captureToolInvocation(name: unknown, args: unknown): DiagnosticToolInvocation {
  name = imageToolName(name, args);
  const command = object(args).command;
  const sample = typeof command === 'string' ? command.slice(0, 8192) : '';
  const hints: typeof programs[number][] = [];
  for (const match of sample.matchAll(/(?:^|[\n;&|])\s*(?:\/(?:usr\/)?bin\/)?([a-z0-9-]+)(?=\s|$)/g)) {
    const program = programs.find(x => x === match[1]);
    if (program && !hints.includes(program)) hints.push(program);
    if (hints.length === 8) break;
  }
  return { name: toolNames.includes(name as typeof toolNames[number]) ? name as typeof toolNames[number] : 'other',
    programHints: hints, commandSampleTruncated: typeof command === 'string' && command.length > 8192 };
}

/** Terminal failures only. Inspect at most 16 Ki UTF-16 units, eight text blocks
 * and three structured error levels. Only fixed labels/numbers leave this module;
 * output phrases are observations, never proof that the OS denied an operation. */
export function captureToolFailure(toolName: unknown, result: unknown, error: unknown): DiagnosticToolFailure {
  toolName = imageToolName(toolName, undefined, result);
  const value = object(result), details = object(value.details);
  const fields: Record<string, unknown> = {
    name: toolNames.includes(toolName as typeof toolNames[number]) ? toolName : 'other',
    outputSignals: [], outputTruncated: false,
  };
  // OMP reports performance-clock milliseconds with fractional precision.
  const duration = typeof details.wallTimeMs === 'number' && Number.isFinite(details.wallTimeMs)
    ? Math.floor(details.wallTimeMs) : details.wallTimeMs;
  for (const [key, input] of [['exitCode', details.exitCode], ['durationMs', duration],
    ['timedOut', details.timedOut], ['signal', details.signal]] as const) {
    if (input !== undefined && diagnosticToolFailureSchema.shape[key].safeParse(input).success) fields[key] = input;
  }
  let nested: unknown = error ?? value.error ?? details.error;
  for (let depth = 0; depth < 3; depth++) {
    const current = object(nested);
    if (errorCodes.includes(current.code as typeof errorCodes[number])) { fields.errorCode = current.code; break; }
    nested = current.cause ?? current.error;
  }
  const content = Array.isArray(value.content) ? value.content : [];
  const indices = content.length > 8 ? [0, 1, 2, 3, content.length - 4, content.length - 3, content.length - 2, content.length - 1]
    : content.map((_, index) => index);
  let budget = 16384;
  let text = '';
  fields.outputTruncated = content.length > 8;
  function sample(input: string) {
    const limit = Math.min(8192, budget);
    if (input.length > limit) fields.outputTruncated = true;
    if (limit === 0) return;
    const part = input.length <= limit ? input : `${input.slice(0, limit / 2)}\n${input.slice(-Math.floor(limit / 2))}`;
    text += `\n${part}`; budget -= Math.min(input.length, limit);
  }
  if (typeof result === 'string') sample(result);
  if (typeof error === 'string') sample(error);
  for (const index of indices) {
    const block = object(content[index]);
    if (block.type === 'text' && typeof block.text === 'string') sample(block.text);
  }
  const httpStatus = /\bHTTP(?:\/\d(?:\.\d)?)?\s+([45]\d\d)\b/i.exec(text)?.[1];
  if (toolName === 'generate_image' && httpStatus) fields.httpStatus = Number(httpStatus);
  fields.outputSignals = outputPatterns.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
  return diagnosticToolFailureSchema.parse(fields);
}

export function toolFailureReason(tool: DiagnosticToolFailure): DiagnosticFailureReason {
  const signals = tool.outputSignals;
  if (signals.includes('image_model_unsupported')) return 'invalid_request';
  if (signals.includes('image_reference_unsupported')) return 'invalid_request';
  if (signals.includes('image_no_images')) return 'upstream';
  if (signals.includes('image_authentication')) return 'authentication';
  if (tool.httpStatus) return classifyDiagnosticFailure({ status: tool.httpStatus }).reasonCode;
  if (tool.timedOut || tool.errorCode === 'ETIMEDOUT' || signals.includes('timeout')) return 'timeout';
  if (['EACCES', 'EPERM', 'EROFS'].includes(tool.errorCode ?? '') ||
    signals.some(x => ['permission_denied', 'operation_not_permitted', 'read_only_filesystem', 'sandbox_denied'].includes(x))) return 'permission';
  if (tool.errorCode === 'ENOENT' || signals.includes('command_not_found') || signals.includes('file_not_found')) return 'not_found';
  if (['ECONNRESET', 'ECONNREFUSED', 'EPIPE'].includes(tool.errorCode ?? '')) return 'network';
  return 'unknown';
}
