#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { parse } from "dotenv";
import { check, type Duplicate } from "./check";
import { parseConfig } from "./config";
import { scanDotenv } from "./dotenv-scan";
import { diagnostic, jsonReport, textLine, type Diagnostic, type Format } from "./report";

type EnvFlag = "--env" | "--example";
type FileFlag = EnvFlag | "--config";

const help = `Usage: env-guard check --env <file> --example <file> [--config <file.json>] [--strict]
       env-guard --help
       env-guard --version`;

class CliError extends Error {
  readonly diagnostics: Diagnostic[];
  constructor(diagnostics: Diagnostic[]) {
    super(diagnostics[0]?.code);
    this.diagnostics = diagnostics;
  }
}

const usageError = (reason: string, flag?: string) =>
  new CliError([diagnostic("usage", { reason, flag: flag ?? null })]);
const fileError = (flag: FileFlag, reason: string) =>
  new CliError([diagnostic("file_unreadable", { flag, reason })]);

// The format is chosen before anything else so that every later failure can be
// reported in it. A missing, repeated or unknown value is a text-mode usage error.
function extractFormat(args: string[]): { format: Format; rest: string[] } {
  const at = args.indexOf("--format");
  if (at === -1) return { format: "text", rest: args };
  const value = args[at + 1];
  if (args.indexOf("--format", at + 1) !== -1 || (value !== "text" && value !== "json")) {
    throw usageError("invalid_format", "--format");
  }
  return { format: value, rest: [...args.slice(0, at), ...args.slice(at + 2)] };
}

function parseArgs(args: string[]) {
  if (args[0] !== "check") throw usageError("unknown_flag");
  const paths: Partial<Record<FileFlag, string>> = {};
  let strict = false;
  for (let i = 1; i < args.length; i++) {
    const flag = args[i];
    if (flag === "--strict" && !strict) {
      strict = true;
      continue;
    }
    if (flag !== "--env" && flag !== "--example" && flag !== "--config") {
      throw usageError("unknown_flag");
    }
    if (paths[flag] !== undefined) throw usageError("unknown_flag");
    const path = args[i + 1];
    if (!path || path.startsWith("--")) {
      throw usageError("missing_value", flag);
    }
    paths[flag] = path;
    i++;
  }

  if (paths["--env"] === undefined) throw usageError("missing_flag", "--env");
  if (paths["--example"] === undefined) throw usageError("missing_flag", "--example");
  return { env: paths["--env"], example: paths["--example"], config: paths["--config"], strict };
}

function readInput(flag: FileFlag, path: string): string {
  try {
    // Nonblocking open prevents a FIFO from stalling the regular-file check.
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    try {
      if (!fstatSync(fd).isFile()) {
        throw fileError(flag, "not_a_file");
      }
      return readFileSync(fd, "utf8");
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (error instanceof CliError) throw error;
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw fileError(flag, "not_found");
    }
    if (code === "EACCES" || code === "EPERM") {
      throw fileError(flag, "permission_denied");
    }
    if (code === "EISDIR") {
      throw fileError(flag, "not_a_file");
    }
    throw fileError(flag, "unreadable");
  }
}

function readEnv(flag: EnvFlag, source: string): Map<string, string> {
  try {
    const prototypeKey = "__proto__";
    if (!source.includes(prototypeKey)) return new Map(Object.entries(parse(source)));

    // dotenv drops this key when assigning to its result object. Use an unused
    // word-only alias, then restore it in both names and values after parsing.
    let alias: string;
    do {
      alias = `X${randomUUID().replaceAll("-", "")}`;
    } while (source.includes(alias));
    const entries = Object.entries(parse(source.replaceAll(prototypeKey, alias)));
    return new Map(entries.map(([name, value]) => [
      name.replaceAll(alias, prototypeKey),
      value.replaceAll(alias, prototypeKey),
    ]));
  } catch {
    throw new CliError([diagnostic("env_parse_failed", { flag })]);
  }
}

// Syntax problems of both files are collected and reported together, --env first.
function lintDotenv(files: readonly [EnvFlag, string][]): Duplicate[] {
  const syntaxErrors: Diagnostic[] = [];
  const duplicates: Duplicate[] = [];
  for (const [flag, source] of files) {
    const { entries, issues } = scanDotenv(source);
    for (const { line, reason } of issues) {
      syntaxErrors.push(diagnostic("syntax_invalid", { flag, line, reason }));
    }
    const seen = new Map<string, { line: number; count: number }>();
    for (const { name, line } of entries) {
      const previous = seen.get(name);
      seen.set(name, { line, count: (previous?.count ?? 0) + 1 });
    }
    for (const [name, { line, count }] of seen) {
      if (count > 1) duplicates.push({ name, flag, line, count });
    }
  }
  if (syntaxErrors.length !== 0) throw new CliError(syntaxErrors);
  return duplicates;
}

function main(args: string[], format: Format): number {
  if (args.length === 1 && args[0] === "--help") {
    console.log(help);
    return 0;
  }
  if (args.length === 1 && args[0] === "--version") {
    const { version } = require("../package.json") as { version: string };
    console.log(version);
    return 0;
  }

  const argsForCheck = parseArgs(args);
  const envSource = readInput("--env", argsForCheck.env);
  const exampleSource = readInput("--example", argsForCheck.example);
  const duplicates = lintDotenv([["--env", envSource], ["--example", exampleSource]]);
  const env = readEnv("--env", envSource);
  const exampleNames = new Set(readEnv("--example", exampleSource).keys());
  const rules = argsForCheck.config === undefined
    ? undefined
    : parseConfig(readInput("--config", argsForCheck.config), exampleNames);
  if (typeof rules === "string") {
    throw new CliError([diagnostic("config_invalid", { flag: "--config", reason: rules })]);
  }

  const { errors, warnings } = check(env, exampleNames, rules, argsForCheck.strict, duplicates);
  const exitCode = errors.length === 0 ? 0 : 1;
  if (format === "json") {
    console.log(jsonReport([...errors, ...warnings], exitCode));
    return exitCode;
  }
  const details = [...errors, ...warnings].map(textLine);
  if (details.length !== 0) console.error(details.join("\n"));
  console.log(`env-guard: errors=${errors.length} warnings=${warnings.length}`);
  return exitCode;
}

function execute(args: string[]): number {
  let format: Format = "text";
  try {
    const parsed = extractFormat(args);
    format = parsed.format;
    return main(parsed.rest, format);
  } catch (error) {
    const diagnostics = error instanceof CliError ? error.diagnostics : [diagnostic("internal_error")];
    if (format === "json") console.log(jsonReport(diagnostics, 2));
    else console.error(diagnostics.map(textLine).join("\n"));
    return 2;
  }
}

process.exitCode = execute(process.argv.slice(2));
