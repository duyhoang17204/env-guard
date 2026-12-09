#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { parse } from "dotenv";
import { check, formatIssues, type Duplicate } from "./check";
import { parseConfig } from "./config";
import { scanDotenv } from "./dotenv-scan";

type EnvFlag = "--env" | "--example";
type FileFlag = EnvFlag | "--config";

const help = `Usage: env-guard check --env <file> --example <file> [--config <file.json>] [--strict]
       env-guard --help
       env-guard --version`;

class CliError extends Error {
  readonly messages: string[];
  constructor(...messages: string[]) {
    super(messages[0]);
    this.messages = messages;
  }
}

function parseArgs(args: string[]) {
  if (args[0] !== "check") throw new CliError("usage reason=unknown_flag");
  const paths: Partial<Record<FileFlag, string>> = {};
  let strict = false;
  for (let i = 1; i < args.length; i++) {
    const flag = args[i];
    if (flag === "--strict" && !strict) {
      strict = true;
      continue;
    }
    if (flag !== "--env" && flag !== "--example" && flag !== "--config") {
      throw new CliError("usage reason=unknown_flag");
    }
    if (paths[flag] !== undefined) throw new CliError("usage reason=unknown_flag");
    const path = args[i + 1];
    if (!path || path.startsWith("--")) {
      throw new CliError(`usage reason=missing_value flag=${flag}`);
    }
    paths[flag] = path;
    i++;
  }

  if (paths["--env"] === undefined) throw new CliError("usage reason=missing_flag flag=--env");
  if (paths["--example"] === undefined) throw new CliError("usage reason=missing_flag flag=--example");
  return { env: paths["--env"], example: paths["--example"], config: paths["--config"], strict };
}

function readInput(flag: FileFlag, path: string): string {
  try {
    // Nonblocking open prevents a FIFO from stalling the regular-file check.
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    try {
      if (!fstatSync(fd).isFile()) {
        throw new CliError(`file_unreadable flag=${flag} reason=not_a_file`);
      }
      return readFileSync(fd, "utf8");
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (error instanceof CliError) throw error;
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw new CliError(`file_unreadable flag=${flag} reason=not_found`);
    }
    if (code === "EACCES" || code === "EPERM") {
      throw new CliError(`file_unreadable flag=${flag} reason=permission_denied`);
    }
    if (code === "EISDIR") {
      throw new CliError(`file_unreadable flag=${flag} reason=not_a_file`);
    }
    throw new CliError(`file_unreadable flag=${flag} reason=unreadable`);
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
    throw new CliError(`env_parse_failed flag=${flag}`);
  }
}

// Syntax problems of both files are collected and reported together, --env first.
function lintDotenv(files: readonly [EnvFlag, string][]): Duplicate[] {
  const syntaxErrors: string[] = [];
  const duplicates: Duplicate[] = [];
  for (const [flag, source] of files) {
    const { entries, issues } = scanDotenv(source);
    for (const { line, reason } of issues) {
      syntaxErrors.push(`syntax_invalid flag=${flag} line=${line} reason=${reason}`);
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
  if (syntaxErrors.length !== 0) throw new CliError(...syntaxErrors);
  return duplicates;
}

function main(args: string[]): number {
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
    throw new CliError(`config_invalid flag=--config reason=${rules}`);
  }

  const { errors, warnings } = check(env, exampleNames, rules, argsForCheck.strict, duplicates);
  const details = [...formatIssues("ERROR", errors), ...formatIssues("WARN", warnings)];
  if (details.length !== 0) console.error(details.join("\n"));
  console.log(`env-guard: errors=${errors.length} warnings=${warnings.length}`);
  return errors.length === 0 ? 0 : 1;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  const messages = error instanceof CliError ? error.messages : ["internal_error"];
  console.error(messages.map((message) => `ERROR ${message}`).join("\n"));
  process.exitCode = 2;
}
