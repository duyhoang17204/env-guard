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

The package is currently unpublished on npm. Run `npm pack` from the repository root after `npm ci`. The pack step builds the CLI and, for version 0.1.0, writes `dev-tools-env-guard-0.1.0.tgz`.

```sh
npm pack
```

From a project's root, use the absolute path to that tarball. The package installs an `env-guard` executable.

```sh
npm install --save-dev /absolute/path/to/dev-tools-env-guard-0.1.0.tgz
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

## Exit codes and secret handling

| Code | Meaning |
| --- | --- |
| `0` | Validation completed with zero errors. Warnings alone also exit with `0`. Help and version commands exit with `0`. |
| `1` | Validation found missing required keys, invalid values, or extra keys in strict mode. |
| `2` | The check could not run because of a usage, file, config, or internal error. |

The CLI reads the supplied files locally without loading their values into the process environment. Completed checks write error and warning counts to stdout and issue details to stderr. Diagnostics omit values, file paths, and stack traces. They can include variable names, so keep sensitive information out of the names themselves. Use placeholders in the example file and fake values in demos and CI.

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

## CI example

Set the CI runner to Node.js 22 or later and use this shell step from the checkout root. `npm test` builds the local CLI before the fixture check.

```sh
set -eu
npm ci
npm test
node dist/cli.js check --env fixtures/.env.valid.fake --example fixtures/.env.example --config env-guard.config.json --strict
```
