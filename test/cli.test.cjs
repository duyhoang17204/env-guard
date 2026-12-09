const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const { version } = require("../package.json");

const root = join(__dirname, "..");
const bin = join(root, "dist", "cli.js");
const paths = ["--env", "env.input", "--example", "env.example"];
const withConfig = [...paths, "--config", "rules.json"];
const summary = (errors, warnings) => `env-guard: errors=${errors} warnings=${warnings}\n`;
const SENTINEL = "FAKE_SECRET_SENTINEL";

// Let each child test choose its color settings independently of the test runner.
const inheritedEnv = { ...process.env };
delete inheritedEnv.NO_COLOR;
delete inheritedEnv.FORCE_COLOR;

function run(args, { cwd = root, env = {} } = {}) {
  const result = spawnSync(process.execPath, [bin, ...args], {
    cwd,
    env: { ...inheritedEnv, ...env },
    encoding: "utf8",
    timeout: 5000,
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}

function expect(result, status, stdout, lines = []) {
  const sensitive = /FAKE_|fake_|80abc|ZodError|Zod|Expected|\bat |node:|\/Users|\/home|\x1b/;
  assert.doesNotMatch(result.stdout, sensitive, "stdout contains input or diagnostic details");
  assert.doesNotMatch(result.stderr, sensitive, "stderr contains input or diagnostic details");
  assert.equal(result.status, status);
  assert.equal(result.stdout, stdout);
  assert.equal(result.stderr, lines.length === 0 ? "" : lines.join("\n") + "\n");
}

function sandbox(t, { env = "", example = "", config = { version: 1, vars: {} } } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "FAKE_DIR_SECRET-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "env.input"), env);
  writeFileSync(join(cwd, "env.example"), example);
  writeFileSync(join(cwd, "rules.json"), typeof config === "string" ? config : JSON.stringify(config));
  return cwd;
}

test("fixture demos enforce all output and exit codes", () => {
  const example = ["--example", "fixtures/.env.example", "--config", "env-guard.config.json"];
  const invalid = ["check", "--env", "fixtures/.env.invalid.fake", ...example];
  expect(run(invalid), 1, summary(2, 1), [
    "ERROR missing DB_PASSWORD",
    "ERROR invalid PORT reason=not_a_number",
    "WARN extra LEGACY_FLAG",
  ]);
  expect(run([...invalid, "--strict"]), 1, summary(3, 0), [
    "ERROR missing DB_PASSWORD",
    "ERROR extra LEGACY_FLAG",
    "ERROR invalid PORT reason=not_a_number",
  ]);
  expect(run(["check", "--env", "fixtures/.env.valid.fake", ...example]), 0, summary(0, 0));
});

test("without config the CLI checks presence, including empty values", (t) => {
  const cwd = sandbox(t, {
    env: `EMPTY=\r\nVALUE="${SENTINEL}#still-value" # comment\r\n${SENTINEL}\r\n`,
    example: "EMPTY=placeholder\nVALUE=unused\n",
  });
  expect(run(["check", ...paths], { cwd }), 0, summary(0, 0));

  writeFileSync(join(cwd, "env.input"), `VALUE=${SENTINEL}\n`);
  expect(run(["check", ...paths], { cwd, env: { EMPTY: SENTINEL } }),
    1, summary(1, 0), ["ERROR missing EMPTY"]);
});

test("extra variables are warnings, with --strict they are errors", (t) => {
  const cwd = sandbox(t, { env: `KNOWN=\nEXTRA=${SENTINEL}\n`, example: "KNOWN=\n" });
  expect(run(["check", ...paths], { cwd }), 0, summary(0, 1), ["WARN extra EXTRA"]);
  expect(run(["check", ...paths, "--strict"], { cwd }), 1, summary(1, 0), ["ERROR extra EXTRA"]);
});

test("checks __proto__ as an ordinary expected or extra variable", (t) => {
  const cwd = sandbox(t, {
    example: "KNOWN=\r\nexport __proto__= # expected\r\n",
    env: `KNOWN="${SENTINEL}"\r\n`,
  });
  expect(run(["check", ...paths], { cwd }), 1, summary(1, 0), ["ERROR missing __proto__"]);

  writeFileSync(join(cwd, "env.example"), "KNOWN=\r\n");
  writeFileSync(join(cwd, "env.input"), `KNOWN=${SENTINEL}\r\nexport __proto__="${SENTINEL}"\r\n`);
  expect(run(["check", ...paths], { cwd }), 0, summary(0, 1), ["WARN extra __proto__"]);
  expect(run(["check", ...paths, "--strict"], { cwd }), 1, summary(1, 0), ["ERROR extra __proto__"]);
});

test("validates __proto__ rules and preserves dotenv syntax and surrounding keys", (t) => {
  const exactValue = `${SENTINEL}#literal\n__proto__=inside quoted data`;
  const sample = [
    "export __proto__=FAKE_OLD",
    'export __proto__="TRUE" # the last assignment wins',
    `VAR__proto__=' ${SENTINEL}__proto__ '`,
    `constructor="${exactValue.replaceAll("\n", "\r\n")}" # multiline value`,
    "toString=`FAKE_BACKTICK`",
    "PORT=7",
  ].join("\r\n") + "\r\n";
  const cwd = sandbox(t, {
    example: "export __proto__=\r\nVAR__proto__=\r\nconstructor=\r\ntoString=\r\nPORT=\r\n",
    env: sample,
    config: {
      version: 1,
      vars: {
        ["__proto__"]: { type: "boolean" },
        VAR__proto__: { type: "enum", values: [` ${SENTINEL}__proto__ `] },
        constructor: { type: "enum", values: [exactValue] },
        toString: { type: "enum", values: ["FAKE_BACKTICK"] },
        PORT: { type: "number" },
      },
    },
  });
  expect(run(["check", ...withConfig, "--strict"], { cwd }), 0, summary(0, 0));

  writeFileSync(join(cwd, "env.input"), sample.replace('"TRUE"', `"${SENTINEL}"`));
  expect(run(["check", ...withConfig], { cwd }), 1, summary(1, 0), [
    "ERROR invalid __proto__ reason=not_boolean",
  ]);
});

test("checks optional and default rules and reports empty for every required type", (t) => {
  const example = "TEXT=\nCOUNT=\nBIT=\nLINK=\nMODE=\nOPTIONAL=\nDEFAULT=\n";
  const cwd = sandbox(t, {
    example,
    env: example.replace("OPTIONAL=\n", ""),
    config: {
      version: 1,
      vars: {
        TEXT: { type: "string" },
        COUNT: { type: "number" },
        BIT: { type: "boolean" },
        LINK: { type: "url" },
        MODE: { type: "enum", values: [SENTINEL] },
        OPTIONAL: { type: "number", required: false },
      },
    },
  });
  expect(run(["check", ...withConfig], { cwd }), 1, summary(6, 0), [
    "ERROR invalid BIT reason=empty",
    "ERROR invalid COUNT reason=empty",
    "ERROR invalid DEFAULT reason=empty",
    "ERROR invalid LINK reason=empty",
    "ERROR invalid MODE reason=empty",
    "ERROR invalid TEXT reason=empty",
  ]);
  writeFileSync(join(cwd, "env.input"),
    `TEXT=${SENTINEL}\nCOUNT=0\nBIT=1\nLINK=ftp://x.test\nMODE=${SENTINEL}\nOPTIONAL=\n`);
  expect(run(["check", ...withConfig], { cwd }), 1, summary(1, 0), ["ERROR missing DEFAULT"]);
  writeFileSync(join(cwd, "env.input"),
    `TEXT="${SENTINEL}"\nCOUNT=-3.5\nBIT=TrUE\nLINK=postgres://x.test/db\nMODE=${SENTINEL}\nDEFAULT=""\nOPTIONAL=${SENTINEL}\n`);
  expect(run(["check", ...withConfig], { cwd }), 1, summary(2, 0), [
    "ERROR invalid DEFAULT reason=empty",
    "ERROR invalid OPTIONAL reason=not_a_number",
  ]);
});

test("validates types without coercion or trimming quoted values", (t) => {
  const cwd = sandbox(t, {
    example: "COUNT=\nBIT=\nLINK=\nMODE=\nTEXT=\n",
    config: {
      version: 1,
      vars: {
        COUNT: { type: "number" },
        BIT: { type: "boolean" },
        LINK: { type: "url" },
        MODE: { type: "enum", values: [SENTINEL] },
        TEXT: { type: "string" },
      },
    },
  });
  const cases = [
    ["1e3", "on", "localhost:3000"],
    ["0x10", "yes", "/path"],
    ["NaN", "2", "not a url"],
    ['" 5"', SENTINEL, `https://[${SENTINEL}`],
    ["1_000", "no", SENTINEL],
    ["9".repeat(400), "off", "x.test"],
  ];
  for (const [count, bit, link] of cases) {
    writeFileSync(join(cwd, "env.input"),
      `COUNT=${count}\nBIT=${bit}\nLINK=${link}\nMODE=${SENTINEL.toLowerCase()}\nTEXT=" "\n`);
    expect(run(["check", ...withConfig], { cwd }), 1, summary(4, 0), [
      "ERROR invalid BIT reason=not_boolean",
      "ERROR invalid COUNT reason=not_a_number",
      "ERROR invalid LINK reason=invalid_url",
      "ERROR invalid MODE reason=not_in_enum",
    ]);
  }

  for (const [count, bit, link] of [
    ["-3", "false", "ftp://x.test"],
    ["1.5", "FALSE", "postgres://x.test/db"],
    ["0", "0", "https://x.test"],
    ["0", "1", "https://user:FAKE_PASS_123@x.test"],
    ["0", "true", "https://x.test"],
  ]) {
    writeFileSync(join(cwd, "env.input"),
      `COUNT=${count}\nBIT=${bit}\nLINK=${link}\nMODE=${SENTINEL}\nTEXT=" "\n`);
    expect(run(["check", ...withConfig], { cwd }), 0, summary(0, 0));
  }
});

test("rejects invalid config with one fixed reason in priority order", (t) => {
  const cwd = sandbox(t, { example: "A=\nB=\n", env: `A=${SENTINEL}\nB=x\n` });
  const inputs = [
    ["invalid_json", `{"version":2,"${SENTINEL}":`],
    ["invalid_schema", { version: 2, vars: { A: { type: "number", required: "yes" } } }],
    ["invalid_schema", { version: "1", vars: {} }],
    ["invalid_schema", { version: 1, vars: [] }],
    ["invalid_schema", { version: 1, vars: { A: ["number"] } }],
    ["invalid_schema", { version: 1, vars: { A: { type: 1 } } }],
    ["unsupported_version", { version: 2, vars: { A: { type: SENTINEL } }, [SENTINEL]: 1 }],
    ["unknown_field", { version: 1, vars: { A: { type: SENTINEL }, B: { type: "string", [SENTINEL]: true } } }],
    ["unknown_field", { version: 1, vars: { A: { type: "string", values: [SENTINEL] } } }],
    ["unknown_field", `{"version":1,"vars":{},"__proto__":{"${SENTINEL}":true}}`],
    ["unknown_type", { version: 1, vars: { A: { type: "enum" }, B: { type: SENTINEL } } }],
    ["enum_values_invalid", { version: 1, vars: { A: { type: "enum" }, [SENTINEL]: { type: "string" } } }],
    ...[[], [""], [SENTINEL, SENTINEL], [1], SENTINEL].map((values) =>
      ["enum_values_invalid", { version: 1, vars: { A: { type: "enum", values } } }]),
    ["name_not_in_example", { version: 1, vars: { [SENTINEL]: { type: "string" } } }],
    ["name_not_in_example", '{"version":1,"vars":{"__proto__":{"type":"string"}}}'],
  ];

  for (const [reason, input] of inputs) {
    writeFileSync(join(cwd, "rules.json"), typeof input === "string" ? input : JSON.stringify(input));
    expect(run(["check", ...withConfig], { cwd }), 2, "", [
      `ERROR config_invalid flag=--config reason=${reason}`,
    ]);
  }
});

test("file failures redact paths and OS messages", (t) => {
  const cwd = sandbox(t);
  mkdirSync(join(cwd, "FAKE_DIRECTORY"));

  for (const flag of ["--env", "--example", "--config"]) {
    for (const [filename, reason] of [
      ["FAKE_NONEXISTENT", "not_found"],
      ["FAKE_DIRECTORY", "not_a_file"],
    ]) {
      const args = [...withConfig];
      args[args.indexOf(flag) + 1] = filename;
      expect(run(["check", ...args], { cwd }), 2, "", [
        `ERROR file_unreadable flag=${flag} reason=${reason}`,
      ]);
    }
  }
});

test("denied permission uses a fixed error", {
  skip: process.platform === "win32" || process.getuid?.() === 0,
}, (t) => {
  const cwd = sandbox(t);
  chmodSync(join(cwd, "env.input"), 0o000);
  expect(run(["check", ...paths], { cwd }), 2, "", [
    "ERROR file_unreadable flag=--env reason=permission_denied",
  ]);
});

test("invocation errors omit unknown arguments and all input paths", () => {
  for (const [args, reason] of [
    [[], "unknown_flag"],
    [["check"], "missing_flag flag=--env"],
    [["check", "--env", "FAKE_PATH"], "missing_flag flag=--example"],
    [["check", "--env", "--example", "FAKE_PATH"], "missing_value flag=--env"],
    [["check", ...paths, "--config"], "missing_value flag=--config"],
    [["check", ...paths, "--format", SENTINEL], "unknown_flag"],
    [["check", ...paths, "--strict", "--strict"], "unknown_flag"],
    [["check", ...paths, "--env", "FAKE_PATH"], "unknown_flag"],
  ]) expect(run(args), 2, "", [`ERROR usage reason=${reason}`]);

  expect(run(["--help"]), 0,
    "Usage: env-guard check --env <file> --example <file> [--config <file.json>] [--strict]\n" +
    "       env-guard --help\n       env-guard --version\n");
  expect(run(["--version"]), 0, `${version}\n`);
});

test("parser errors omit the thrown message for both flags", (t) => {
  const cwd = sandbox(t, { env: "KNOWN=ok\n", example: "KNOWN=FAKE_FAIL_PARSE\n" });
  const preload = join(cwd, "preload.cjs");
  writeFileSync(preload, `
    const dotenv = require(${JSON.stringify(require.resolve("dotenv"))});
    const parse = dotenv.parse;
    dotenv.parse = (source) => {
      if (source.includes("FAKE_FAIL_PARSE")) throw new Error("FAKE_PARSE_ERROR");
      return parse(source);
    };
  `);
  const args = ["--require", preload, bin, "check", ...paths];
  const spawn = () => spawnSync(process.execPath, args, {
    cwd,
    env: inheritedEnv,
    encoding: "utf8",
    timeout: 5000,
  });
  expect(spawn(), 2, "", ["ERROR env_parse_failed flag=--example"]);
  writeFileSync(join(cwd, "env.input"), "KNOWN=FAKE_FAIL_PARSE\n");
  expect(spawn(), 2, "", ["ERROR env_parse_failed flag=--env"]);
});

test("diagnostics are sorted, stable, uncolored and sanitize invalid variable names", (t) => {
  const cwd = sandbox(t, {
    env: `Z_EXTRA=${SENTINEL}\nA_EXTRA=${SENTINEL}\nFAKE-INVALID=${SENTINEL}\n`,
    example: "Z_EXPECTED=\nB_EXPECTED=\n",
  });
  const lines = [
    "ERROR missing B_EXPECTED",
    "ERROR missing Z_EXPECTED",
    "WARN extra A_EXTRA",
    "WARN extra <invalid-name>",
    "WARN extra Z_EXTRA",
  ];
  for (const env of [{}, { FORCE_COLOR: "1" }, { NO_COLOR: "1" }]) {
    expect(run(["check", ...paths], { cwd, env }), 1, summary(2, 3), lines);
  }
});
