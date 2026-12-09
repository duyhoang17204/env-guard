# env-guard

env-guard checks a dotenv file against the keys in an example file. Add a JSON config to validate values and mark selected keys optional, or use strict mode to fail on extra keys.

## Setup

Use Node.js 22 or later and run these commands from the repository root.

```sh
npm ci
npm run build
npm test
```

The test command rebuilds the CLI before running the tests.

## Install from a local tarball

The package is currently unpublished on npm. Run `npm pack` from the repository root after `npm ci`. The pack step builds the CLI and, for version 0.2.0, writes `dev-tools-env-guard-0.2.0.tgz`.

```sh
npm pack
```

From a project's root, use the absolute path to that tarball. The package installs an `env-guard` executable.

```sh
npm install --save-dev /absolute/path/to/dev-tools-env-guard-0.2.0.tgz
./node_modules/.bin/env-guard --version
./node_modules/.bin/env-guard check --env .env --example .env.example
```

## Check a dotenv file

```text
env-guard check --env <file> --example <file> [--config <file.json>] [--strict] [--format text|json]
```

| Option | Behavior |
| --- | --- |
| `--env <file>` | Required. The dotenv file to check. |
| `--example <file>` | Required. The dotenv file that defines the expected keys. Placeholder values are ignored. |
| `--config <file.json>` | Optional. Enables value validation and optional keys using a version 1 JSON config. |
| `--strict` | Optional. Reports extra keys as errors. By default, extra keys produce warnings. |
| `--format text\|json` | Optional. Defaults to `text`. `json` prints one machine-readable report on stdout. See [JSON output](#json-output). |

Use `env-guard --help` for the command syntax and `env-guard --version` for the installed version.

## Validation rules

Without a config, every example key must be present in the input, and an empty value counts as present. With a config, each example key defaults to a required, non-empty string unless its rule says otherwise. A rule with `"required": false` accepts a missing or empty value and still validates any non-empty value. Every key in `vars` must also appear in the example file.

```json
{
  "version": 1,
  "vars": {
    "APP_NAME": { "type": "string" },
    "PORT": { "type": "number" },
    "FEATURE_ENABLED": { "type": "boolean", "required": false },
    "API_URL": { "type": "url" },
    "NODE_ENV": { "type": "enum", "values": ["development", "staging", "production"] },
    "DB_PASSWORD": { "type": "string" }
  }
}
```

| Type | Accepted values |
| --- | --- |
| `string` | Any non-empty parsed string, including quoted whitespace. |
| `number` | A finite base-10 integer or decimal, optionally starting with a minus sign. |
| `boolean` | `true` or `false` (case-insensitive), or `1` or `0`. |
| `url` | A parseable absolute URL with a scheme followed by `://`, such as `https://example.test/api`. |
| `enum` | An exact, case-sensitive match in a list of one or more distinct, non-empty strings. |

## Dotenv syntax

Before validating, env-guard scans both the `--env` and the `--example` file for lines that dotenv would silently drop or misread. A file with such a line is not validated: the command exits with `2`. In the default text format it prints one `ERROR` line per problem to stderr and no summary line. With `--format json` the same problems are issues in the report.

```text
ERROR syntax_invalid flag=<--env|--example> line=N reason=<missing_assignment|unclosed_quote>
```

| Reason | Meaning |
| --- | --- |
| `missing_assignment` | A line that is not blank, not a comment, and has no `NAME=` or `NAME: ` assignment (optionally after `export`). dotenv ignores it. |
| `unclosed_quote` | A value starts with `'`, `"`, or a backtick but has no closing quote, and the rest of that line holds no other quote of the same kind. dotenv falls back to reading the raw text as the value. |

- All problems in both files are reported together, `--env` first, in line order. The number of reported problems is not capped.
- `line=N` is the 1-based line of the problem. Lines are counted after normalizing `\r\n` and `\r` to `\n`.
- A file that cannot be read still reports `file_unreadable` and wins over any syntax error.
- The output never contains values or the raw text of a line.

### Duplicate names

If a name is assigned more than once in a file, dotenv keeps the last assignment. env-guard keeps that behavior and reports a warning, per file and per name:

```text
WARN duplicate NAME flag=<--env|--example> line=N count=C
```

`line` is the line of the last assignment and `count` is how many assignments the name has. Duplicates count toward `warnings` and `--strict` does not turn them into errors. They never change the exit code on their own.

### Behavior change in 0.2.0

A file that exited with `0` or `1` in 0.1.0 now exits with `2` if it has a line without an assignment or an unclosed quote. Fix those lines, or remove them, before upgrading a CI job.

### Known limits

The scanner reports only what it is certain about. It follows the structure dotenv 18 uses, so these cases are not reported:

- `A="abc` followed on a later line by `B=x"` is not reported. dotenv reads it as one multi-line value for `A`, so `B` is not defined.
- `A="x" junk` and `A="abc\"` are not reported.
- An `unclosed_quote` is not reported when the rest of the same line contains another quote of the same kind.
- `A:` followed by `B=2` on the next line: dotenv takes `B=2` as the value of `A`. If the example file lists `B`, the check reports `missing B` and exits with `1`. If it does not, there is no message.
- U+2028 and U+2029 only affect line counting: they do not count as line breaks, so `line=N` is the physical line that ends with `\n`. No error is reported for text after U+2028 or U+2029 on the same line.
- `dotenv.parse` 18.0.10 is quadratic in time on a file that has no assignment lines at all, only whitespace and line breaks. How slow depends on the machine and the file size. A file with a single `A=1` line is fast. This behavior is in the dependency and was already present in 0.1.0.

## JSON output

Add `--format json` to get one machine-readable report instead of the text lines. The default is `--format text`, and `--format text` prints exactly the same bytes as running without the flag.

```sh
node dist/cli.js check --env fixtures/.env.valid.fake --example fixtures/.env.example --config env-guard.config.json --strict --format json
```

```json
{"schemaVersion":1,"status":"ok","exitCode":0,"summary":{"errors":0,"warnings":0},"issues":[]}
```

Schema version 1:

| Field | Meaning |
| --- | --- |
| `schemaVersion` | Always `1`. |
| `status` | `ok` for exit `0`, `failed` for exit `1`, `error` for exit `2`. |
| `exitCode` | The process exit code. It is the same as in text mode and always agrees with `status`. |
| `summary` | `{ "errors": N, "warnings": N }`, counted from `issues`. |
| `issues` | A list of objects, errors first and then warnings, in the same order as the text lines. |

Every issue has the same seven keys. A value that does not apply is `null`.

| Key | Values |
| --- | --- |
| `level` | `error` or `warning`. |
| `code` | `missing`, `invalid`, `extra`, `duplicate`, `syntax_invalid`, `file_unreadable`, `config_invalid`, `env_parse_failed`, `usage`, or `internal_error`. |
| `name` | The variable name, or `null`. A name that is not a plain identifier is shown as `<invalid-name>`. |
| `flag` | The option the issue is about, such as `--env`, `--example`, or `--config`, or `null`. |
| `line` | A 1-based line number, or `null`. Set for `syntax_invalid` and `duplicate`. |
| `reason` | A short fixed code such as `not_a_number`, `missing_assignment`, or `not_found`, or `null`. |
| `count` | How many times a duplicated name is assigned, or `null`. |

Rules for JSON mode:

- stdout holds exactly one line of JSON and stderr stays empty.
- The exit code is `0`, `1`, or `2`, as in text mode. Warnings alone give `ok` and exit `0`.
- With `--strict`, only `extra` becomes an error. `duplicate` stays a warning.
- Errors that stop the check, such as an unreadable file, a syntax problem, or an invalid config, give `status` `error` and exit `2`. They are reported as issues, so a CI step can read one format for every outcome.
- The number of issues is not capped. A file with 150,000 syntax errors is reported in full.
- Reports never contain values, raw lines, file paths, or stack traces.
- `--format` may appear anywhere after the program name, before or after `check`.
- A missing, repeated, or unknown value, such as `--format xml`, `--format JSON`, or `--format` at the end, is a usage error. It is printed in text, whatever other options you pass: `ERROR usage reason=invalid_format flag=--format`, exit `2`.
- `--format=json` is not accepted and gives `ERROR usage reason=unknown_flag` in text, exit `2`.
- `--help` and `--version` always print plain text and exit `0`, even with `--format json`.

A failed check, using `fixtures/.env.invalid.fake` with `--strict`. It exits with `1`.

```json
{"schemaVersion":1,"status":"failed","exitCode":1,"summary":{"errors":3,"warnings":0},"issues":[{"level":"error","code":"missing","name":"DB_PASSWORD","flag":null,"line":null,"reason":null,"count":null},{"level":"error","code":"extra","name":"LEGACY_FLAG","flag":null,"line":null,"reason":null,"count":null},{"level":"error","code":"invalid","name":"PORT","flag":null,"line":null,"reason":"not_a_number","count":null}]}
```

The same file without `--strict`. The extra key is now a warning, so there are two errors and one warning. It still exits with `1`.

```json
{"schemaVersion":1,"status":"failed","exitCode":1,"summary":{"errors":2,"warnings":1},"issues":[{"level":"error","code":"missing","name":"DB_PASSWORD","flag":null,"line":null,"reason":null,"count":null},{"level":"error","code":"invalid","name":"PORT","flag":null,"line":null,"reason":"not_a_number","count":null},{"level":"warning","code":"extra","name":"LEGACY_FLAG","flag":null,"line":null,"reason":null,"count":null}]}
```

A duplicate warning, using `fixtures/.env.dup.fake` with `--strict`. It exits with `0`.

```json
{"schemaVersion":1,"status":"ok","exitCode":0,"summary":{"errors":0,"warnings":1},"issues":[{"level":"warning","code":"duplicate","name":"PORT","flag":"--env","line":4,"reason":null,"count":2}]}
```

Syntax errors, using `fixtures/.env.syntax.fake`. It exits with `2`.

```json
{"schemaVersion":1,"status":"error","exitCode":2,"summary":{"errors":2,"warnings":0},"issues":[{"level":"error","code":"syntax_invalid","name":null,"flag":"--env","line":2,"reason":"missing_assignment","count":null},{"level":"error","code":"syntax_invalid","name":null,"flag":"--env","line":3,"reason":"unclosed_quote","count":null}]}
```

An unreadable input file, here a path that does not exist. It exits with `2`.

```json
{"schemaVersion":1,"status":"error","exitCode":2,"summary":{"errors":1,"warnings":0},"issues":[{"level":"error","code":"file_unreadable","name":null,"flag":"--env","line":null,"reason":"not_found","count":null}]}
```

In a shell script, read the status with any JSON tool. This example needs only Node.js.

```sh
node dist/cli.js check --env .env --example .env.example --format json \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=JSON.parse(s);console.log(r.status,r.summary.errors)})'
```

## Exit codes and secret handling

| Code | Meaning |
| --- | --- |
| `0` | Validation completed with zero errors. Warnings alone also exit with `0`. Help and version commands exit with `0`. |
| `1` | Validation found missing required keys, invalid values, or extra keys in strict mode. |
| `2` | The check could not run because of a usage, file, config, dotenv syntax, or internal error. |

The CLI reads the supplied files locally without loading their values into the process environment. In text mode, completed checks write error and warning counts to stdout and issue details to stderr. A check that exits with `2` writes only error lines to stderr. In JSON mode, everything goes to stdout as one line. Diagnostics omit values, file paths, and stack traces. They can include variable names, so keep sensitive information out of the names themselves. Use placeholders in the example file and fake values in demos and CI.

## Demo

After building, run this from the repository root using the bundled fake fixture.

```sh
node dist/cli.js check --env fixtures/.env.valid.fake --example fixtures/.env.example --config env-guard.config.json --strict
```

The command exits with code `0` and prints this summary.

```text
env-guard: errors=0 warnings=0
```

To see a strict-mode failure, run the same command with `fixtures/.env.invalid.fake` as the input. It exits with code `1` and reports three errors, including the extra key.

To see syntax errors, use `fixtures/.env.syntax.fake`. It exits with code `2`, prints these lines to stderr, and prints no summary line.

```text
ERROR syntax_invalid flag=--env line=2 reason=missing_assignment
ERROR syntax_invalid flag=--env line=3 reason=unclosed_quote
```

To see a duplicate warning, use `fixtures/.env.dup.fake`. It exits with code `0`, even with `--strict`.

```text
WARN duplicate PORT flag=--env line=4 count=2
env-guard: errors=0 warnings=1
```

## CI example

Set the CI runner to Node.js 22 or later and use this shell step from the checkout root. `npm test` builds the local CLI before the fixture check.

```sh
set -eu
npm ci
npm test
node dist/cli.js check --env fixtures/.env.valid.fake --example fixtures/.env.example --config env-guard.config.json --strict
```
