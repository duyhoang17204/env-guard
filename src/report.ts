// One diagnostic model for both output formats. Every string in it comes from a
// closed set or from safeName: never a value, a raw line, a path or a message.

export type Diagnostic = {
  level: "error" | "warning";
  code: string;
  name: string | null;
  flag: string | null;
  line: number | null;
  reason: string | null;
  count: number | null;
};

export type Format = "text" | "json";

export function safeName(name: string): string {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : "<invalid-name>";
}

export function diagnostic(
  code: string,
  fields: Partial<Omit<Diagnostic, "code" | "level">> = {},
  level: Diagnostic["level"] = "error",
): Diagnostic {
  return { level, code, name: null, flag: null, line: null, reason: null, count: null, ...fields };
}

// `usage` has always printed reason before flag; the others print flag first.
export function textLine(d: Diagnostic): string {
  const fields: [string, string | number | null][] = d.code === "usage"
    ? [["reason", d.reason], ["flag", d.flag]]
    : [["flag", d.flag], ["line", d.line], ["reason", d.reason], ["count", d.count]];
  const parts = [d.level === "error" ? "ERROR" : "WARN", d.code];
  if (d.name !== null) parts.push(d.name);
  for (const [key, value] of fields) if (value !== null) parts.push(`${key}=${value}`);
  return parts.join(" ");
}

export function jsonReport(diagnostics: readonly Diagnostic[], exitCode: 0 | 1 | 2): string {
  const count = (level: Diagnostic["level"]) => diagnostics.filter((d) => d.level === level).length;
  return JSON.stringify({
    schemaVersion: 1,
    status: exitCode === 0 ? "ok" : exitCode === 1 ? "failed" : "error",
    exitCode,
    summary: { errors: count("error"), warnings: count("warning") },
    issues: diagnostics.map((d) => ({
      level: d.level,
      code: d.code,
      name: d.name,
      flag: d.flag,
      line: d.line,
      reason: d.reason,
      count: d.count,
    })),
  });
}
