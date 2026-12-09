#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { parse } from "dotenv";
import { check, formatIssues } from "./check";
import { parseConfig } from "./config";

type EnvFlag = "--env" | "--example";
type FileFlag = EnvFlag | "--config";

const help = `Usage: env-guard check --env <file> --example <file> [--config <file.json>] [--strict]
       env-guard --help
       env-guard --version`;

class CliError extends Error {}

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

function readEnv(flag: EnvFlag, path: string): Map<string, string> {
  const source = readInput(flag, path);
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
  const env = readEnv("--env", argsForCheck.env);
  const exampleNames = new Set(readEnv("--example", argsForCheck.example).keys());
  const rules = argsForCheck.config === undefined
    ? undefined
    : parseConfig(readInput("--config", argsForCheck.config), exampleNames);
  if (typeof rules === "string") {
    throw new CliError(`config_invalid flag=--config reason=${rules}`);
  }

  const { errors, warnings } = check(env, exampleNames, rules, argsForCheck.strict);
  const details = [...formatIssues("ERROR", errors), ...formatIssues("WARN", warnings)];
  if (details.length !== 0) console.error(details.join("\n"));
  console.log(`env-guard: errors=${errors.length} warnings=${warnings.length}`);
  return errors.length === 0 ? 0 : 1;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof CliError ? `ERROR ${error.message}` : "ERROR internal_error");
  process.exitCode = 2;
}
