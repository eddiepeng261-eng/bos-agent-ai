import { z } from "zod";
import { cuaComputerParamsSchema } from "../src/shared/cua-computer";

/**
 * The model-facing parameter schema. `cuaComputerParamsSchema` is a
 * discriminated union, so `z.toJSONSchema` emits a root `oneOf` with no root
 * `type`. OpenAI-style function APIs reject that shape with
 * `invalid_function_parameters: schema must be a JSON Schema of 'type: "object"'`
 * before any token is produced, which fails the whole turn.
 *
 * The wire schema therefore declares one closed object: `action` becomes the
 * enumeration of the union's discriminators, every other property keeps its
 * single definition, and only fields required by every branch stay required.
 * `cuaComputerParamsSchema` still validates the real per-action contract in this
 * extension and in Main; this only describes it to the model.
 */
export function cuaToolParameters(): Record<string, unknown> {
  const union = z.toJSONSchema(cuaComputerParamsSchema) as {
    $schema?: string;
    oneOf: Array<{
      properties: Record<string, Record<string, unknown>>;
      required?: string[];
    }>;
  };
  const branches = union.oneOf;
  const definitions = new Map<string, Map<string, Record<string, unknown>>>();
  for (const branch of branches)
    for (const [name, shape] of Object.entries(branch.properties))
      definitions.set(name, new Map([...(definitions.get(name) ?? []), [JSON.stringify(shape), shape]]));
  const properties: Record<string, unknown> = {};
  for (const [name, shapes] of definitions) {
    const variants = [...shapes.values()];
    if (variants.length === 1) {
      properties[name] = variants[0];
      continue;
    }
    // Every discriminated branch pins its own literal; expose the closed set
    // instead of repeating a different `const` per branch.
    const constants = variants.flatMap(variant => ("const" in variant ? [variant.const] : []));
    properties[name] =
      constants.length === variants.length && variants.every(variant => variant.type === "string")
        ? { type: "string", enum: constants }
        : { anyOf: variants };
  }
  const required = (branches[0]?.required ?? []).filter(name =>
    branches.every(branch => branch.required?.includes(name)),
  );
  // A flat root cannot say "required only for this action". Name the action in
  // each property's description so the model still sees the real contract that
  // cuaComputerParamsSchema enforces on execution.
  for (const name of definitions.keys()) {
    const needs = branches
      .filter(branch => branch.required?.includes(name))
      .map(branch => branch.properties.action.const);
    if (!needs.length || needs.length === branches.length) continue;
    const shape = properties[name] as Record<string, unknown>;
    const hint = `Required for action: ${needs.join(", ")}.`;
    properties[name] = { ...shape, description: shape.description ? `${shape.description} ${hint}` : hint };
  }
  return { $schema: union.$schema, type: "object", properties, required, additionalProperties: false };
}

export function invalidComputerRequest(error: z.ZodError) {
  // Only top-level schema fields, never the invalid values or unknown keys.
  const fields = [...new Set(error.issues.flatMap(({ path }) => typeof path[0] === "string" ? [path[0]] : []))].slice(0, 4);
  let message = fields.length ? `Missing or invalid ${fields.join(", ")}.` : "Arguments do not match the selected computer action.";
  if (fields.includes("targetRef") || fields.includes("observationId"))
    message += " For input, copy targetRef and observationId from the same fresh observation.";
  if (fields.includes("gesture"))
    message += " Put type and any at object inside gesture.";
  return { code: "INVALID_REQUEST", outcome: "not_executed", message } as const;
}
