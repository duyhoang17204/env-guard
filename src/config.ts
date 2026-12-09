import { z } from "zod";

const objectRecord = z.custom<Record<string, unknown>>(
  (value) => typeof value === "object" && value !== null && !Array.isArray(value),
);
const configShape = z.object({ version: z.number(), vars: objectRecord });
const ruleShape = z.object({
  type: z.string(),
  required: z.boolean().default(true),
});
const enumValues = z.array(z.string().min(1)).min(1)
  .refine((values) => new Set(values).size === values.length);

type ValueRule = {
  schema: z.ZodType<string>;
  reason: "empty" | "not_a_number" | "not_boolean" | "invalid_url" | "not_in_enum";
};

export type Rule = ValueRule & { required: boolean };

const valueRules = {
  string: { schema: z.string().min(1), reason: "empty" },
  number: {
    schema: z.string().regex(/^-?\d+(?:\.\d+)?$/).refine((value) => Number.isFinite(Number(value))),
    reason: "not_a_number",
  },
  boolean: { schema: z.string().regex(/^(?:true|false|1|0)$/i), reason: "not_boolean" },
  url: {
    schema: z.string().regex(/^[A-Za-z][A-Za-z0-9+.-]*:\/\//).refine((value) => URL.canParse(value)),
    reason: "invalid_url",
  },
} satisfies Record<string, ValueRule>;

export const defaultRule: Rule = { ...valueRules.string, required: true };

const variableType = z.enum(["string", "number", "boolean", "url", "enum"]);

type ConfigError = "invalid_json" | "invalid_schema" | "unsupported_version" |
  "unknown_field" | "unknown_type" | "enum_values_invalid" | "name_not_in_example";

export function parseConfig(
  source: string,
  exampleNames: ReadonlySet<string>,
): ReadonlyMap<string, Rule> | ConfigError {
  let input: unknown;
  try {
    input = JSON.parse(source);
  } catch {
    return "invalid_json";
  }

  const root = objectRecord.safeParse(input);
  if (!root.success) return "invalid_schema";

  const config = configShape.safeParse(root.data);
  if (!config.success) return "invalid_schema";

  const rules = [];
  for (const [name, raw] of Object.entries(config.data.vars)) {
    const fields = objectRecord.safeParse(raw);
    if (!fields.success) return "invalid_schema";
    const shape = ruleShape.safeParse(fields.data);
    if (!shape.success) return "invalid_schema";
    rules.push({ name, fields: fields.data, ...shape.data });
  }

  // Check each category across all rules before considering the next category.
  if (config.data.version !== 1) return "unsupported_version";
  if (Object.keys(root.data).some((key) => key !== "version" && key !== "vars")) {
    return "unknown_field";
  }
  for (const { fields, type } of rules) {
    if (Object.keys(fields).some((key) =>
      key !== "type" && key !== "required" && !(key === "values" && type === "enum")
    )) return "unknown_field";
  }

  const typedRules = rules.map((rule) => ({ ...rule, parsedType: variableType.safeParse(rule.type) }));
  const configRules = new Map<string, Rule>();
  let badEnum = false;
  for (const { name, fields, parsedType, required } of typedRules) {
    if (!parsedType.success) return "unknown_type";
    if (parsedType.data !== "enum") {
      configRules.set(name, { ...valueRules[parsedType.data], required });
      continue;
    }
    const values = enumValues.safeParse(fields.values);
    if (!values.success) {
      badEnum = true;
      continue;
    }
    const allowed = new Set(values.data);
    configRules.set(name, {
      required,
      schema: z.string().refine((value) => allowed.has(value)),
      reason: "not_in_enum",
    });
  }

  if (badEnum) return "enum_values_invalid";
  if (rules.some(({ name }) => !exampleNames.has(name))) return "name_not_in_example";
  return configRules;
}
