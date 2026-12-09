import { defaultRule, type Rule } from "./config";
import { diagnostic, safeName, type Diagnostic } from "./report";

export type Duplicate = {
  name: string;
  flag: "--env" | "--example";
  line: number;
  count: number;
};

type Issue = {
  name: string;
  detail: "missing" | "invalid" | "extra" | "duplicate";
  reason?: Rule["reason"];
  duplicate?: Duplicate;
};

export function check(
  env: ReadonlyMap<string, string>,
  exampleNames: ReadonlySet<string>,
  rules: ReadonlyMap<string, Rule> | undefined,
  strict: boolean,
  duplicates: readonly Duplicate[] = [],
): { errors: Diagnostic[]; warnings: Diagnostic[] } {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];

  for (const name of exampleNames) {
    const rule = rules?.get(name) ?? defaultRule;
    const value = env.get(name);
    if (value === undefined) {
      if (rule.required) errors.push({ name, detail: "missing" });
    } else if (rules !== undefined) {
      if (value === "") {
        if (rule.required) errors.push({ name, detail: "invalid", reason: "empty" });
      } else if (!rule.schema.safeParse(value).success) {
        errors.push({ name, detail: "invalid", reason: rule.reason });
      }
    }
  }

  const extras = strict ? errors : warnings;
  for (const name of env.keys()) {
    if (!exampleNames.has(name)) extras.push({ name, detail: "extra" });
  }

  // Duplicates are always warnings: --strict only raises extra variables.
  for (const duplicate of duplicates) {
    warnings.push({ name: duplicate.name, detail: "duplicate", duplicate });
  }

  return { errors: toDiagnostics("error", errors), warnings: toDiagnostics("warning", warnings) };
}

function compareNames(a: Issue, b: Issue): number {
  if (a.name < b.name) return -1;
  if (a.name > b.name) return 1;
  return 0;
}

function toDiagnostics(level: Diagnostic["level"], issues: Issue[]): Diagnostic[] {
  return issues.sort(compareNames).map(({ name, detail, reason, duplicate }) => diagnostic(detail, {
    name: safeName(name),
    reason: reason ?? null,
    ...(duplicate === undefined ? {} : {
      flag: duplicate.flag,
      line: duplicate.line,
      count: duplicate.count,
    }),
  }, level));
}
