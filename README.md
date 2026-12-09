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
env-guard check --env <file> --example <file> [--config <file.json>] [--strict]
```

| Option | Behavior |
| --- | --- |
| `--env <file>` | Required. The dotenv file to check. |
| `--example <file>` | Required. The dotenv file that defines the expected keys. Placeholder values are ignored. |
| `--config <file.json>` | Optional. Enables value validation and optional keys using a version 1 JSON config. |
| `--strict` | Optional. Reports extra keys as errors. By default, extra keys produce warnings. |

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

Before validating, env-guard scans both the `--env` and the `--example` file for lines that dotenv would silently drop or misread. A file with such a line is not validated: the command prints one `ERROR` line per problem to stderr, prints no summary line, and exits with `2`.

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
- `A:` followed by `B=2` on the next line: dotenv takes `B=2` as the value of `A`, so the check reports `B` as missing and exits with `1`.
- U+2028 and U+2029 do not count as line breaks.
- `dotenv.parse` 18.0.10 is quadratic on a file made only of line breaks. An 80 KB file of that kind takes about 34 seconds. This behavior is in the dependency and was already present in 0.1.0.

## Exit codes and secret handling

| Code | Meaning |
| --- | --- |
| `0` | Validation completed with zero errors. Warnings alone also exit with `0`. Help and version commands exit with `0`. |
| `1` | Validation found missing required keys, invalid values, or extra keys in strict mode. |
| `2` | The check could not run because of a usage, file, config, dotenv syntax, or internal error. |

The CLI reads the supplied files locally without loading their values into the process environment. Completed checks write error and warning counts to stdout and issue details to stderr. A check that exits with `2` writes only error lines to stderr. Diagnostics omit values, file paths, and stack traces. They can include variable names, so keep sensitive information out of the names themselves. Use placeholders in the example file and fake values in demos and CI.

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
