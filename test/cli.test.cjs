const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");
const { parse } = require("dotenv");
const { version } = require("../package.json");
const { scanDotenv } = require("../dist/dotenv-scan.js");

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
    env: `EMPTY=\r\nVALUE="${SENTINEL}#still-value" # comment\r\n# ${SENTINEL}\r\n`,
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
  // The last assignment wins; the repeated key is only reported as a duplicate.
  const duplicate = "WARN duplicate __proto__ flag=--env line=2 count=2";
  expect(run(["check", ...withConfig, "--strict"], { cwd }), 0, summary(0, 1), [duplicate]);

  writeFileSync(join(cwd, "env.input"), sample.replace('"TRUE"', `"${SENTINEL}"`));
  expect(run(["check", ...withConfig], { cwd }), 1, summary(1, 1), [
    "ERROR invalid __proto__ reason=not_boolean",
    duplicate,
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
    [["check", ...paths, "--format", SENTINEL], "invalid_format flag=--format"],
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

const issue = (line, reason) => ({ line, reason });
const names = (source) => scanDotenv(source).entries.map(({ name }) => name);

test("syntax and duplicate fixture demos", () => {
  const base = ["--example", "fixtures/.env.example", "--config", "env-guard.config.json"];
  expect(run(["check", "--env", "fixtures/.env.syntax.fake", ...base]), 2, "", [
    "ERROR syntax_invalid flag=--env line=2 reason=missing_assignment",
    "ERROR syntax_invalid flag=--env line=3 reason=unclosed_quote",
  ]);
  for (const extra of [[], ["--strict"]]) {
    expect(run(["check", "--env", "fixtures/.env.dup.fake", ...base, ...extra]), 0, summary(0, 1), [
      "WARN duplicate PORT flag=--env line=4 count=2",
    ]);
  }
});

test("scanner reports certain syntax errors with source line numbers", () => {
  const missing = (...lines) => lines.map((line) => issue(line, "missing_assignment"));
  const cases = [
    ["A=1\nBROKEN\nB=2\n", missing(2)],
    ["export FOO\nA=1\n", missing(1)],
    ["A B=1\n=5\nA:1\nexport\n", missing(1, 2, 3, 4)],
    ["  \tBROKEN\n\n\n}\n", missing(1, 4)],
    ["A=1\nB\n\n\nC\n", missing(2, 5)],
    ["A=1\r\nBROKEN\r\nC=2\r\n", missing(2)],
    ["A=1\rBROKEN\rC=2", missing(2)],
    ["\uFEFFA=1\nBROKEN", missing(2)],
    ["A=\n\"abc\n", missing(2)],
    ['A="x\nB=1\n', [issue(1, "unclosed_quote")]],
    ['A=1\nB="abc', [issue(2, "unclosed_quote")]],
    ['A=1\r\nB="abc\r\nC=2\r\n', [issue(2, "unclosed_quote")]],
    ["A=`abc\nB='abc\n", [issue(1, "unclosed_quote"), issue(2, "unclosed_quote")]],
    ["A=  \"abc\nB:  'abc # note\n", [issue(1, "unclosed_quote"), issue(2, "unclosed_quote")]],
    ['A="abc # no closing quote\nB=1\n', [issue(1, "unclosed_quote")]],
    ['A="x\nBROKEN\nB=1\n', [issue(1, "unclosed_quote"), issue(2, "missing_assignment")]],
  ];
  for (const [source, expected] of cases) {
    assert.deepEqual(scanDotenv(source).issues, expected, JSON.stringify(source));
  }
});

test("scanner accepts everything dotenv accepts, including multi-line values", () => {
  const pem = `-----BEGIN FAKE KEY-----\nFAKE_${"A".repeat(20)}\n-----END FAKE KEY-----`;
  const valid = [
    "A=1\nB = 2\nexport C=3\nexport  D = 4\nE: 5\nF:\t6\n  G=7\n\tH=8\n",
    "# comment\n   # indented comment\nA=1 # trailing\nB=\"x # not a comment\" # comment\n\n\n",
    'A="line1\nline2"\nB=\'x\ny\'\nC=`p\nq`\nD=1\n',
    `KEY="${pem}"\nNEXT=1\n`,
    'A="line1\r\nline2"\r\nB=2\r\n',
    "A=1\r\nB=2\r\n",
    "A=1\rB=2\r",
    "\uFEFFA=1\nB=2\n",
    'A="x" junk\nB="abc\\"\nC=""\nD=\'\'\nE=\nF=it\'s\nG=a"b\nH=\'it\'s\'\n',
    'A="abc\\"\nB=1\n',
    "A=\n'x'\n",
    "A:\nB=2\n",
    "A=1\u2028B=2\nC=3 # c\u2028D=4\n",
    "A-B=1\nA.B=2\n1A=3\n__proto__=4\nconstructor=5\n",
    "",
    "\n\n   \n",
    "A=1",
  ];
  for (const source of valid) {
    assert.deepEqual(scanDotenv(source).issues, [], JSON.stringify(source));
  }
  const { entries } = scanDotenv("# c\n\nexport A=1\n  B: 2\n\nC=\"x\ny\"\nD=4\r\nE=5");
  assert.deepEqual(entries, [
    { name: "A", line: 3 }, { name: "B", line: 4 }, { name: "C", line: 6 },
    { name: "D", line: 8 }, { name: "E", line: 9 },
  ]);
});

test("the CLI accepts valid multi-line, CRLF and BOM files with the values dotenv returns", (t) => {
  const source = [
    "\uFEFFexport A = 1",
    'B="line1',
    "line2 # kept",
    'line3" # comment',
    "C: 3\t# note",
    "  D=4",
    "# E=5",
    "F=",
    `G="${SENTINEL}" trailing`,
    "H=\"it's\"",
  ];
  const example = "A=\nB=\nC=\nD=\nF=\nG=\nH=\n";
  const cwd = sandbox(t, { example, env: source.join("\n") + "\n" });
  expect(run(["check", ...paths], { cwd }), 0, summary(0, 0));
  writeFileSync(join(cwd, "env.input"), source.join("\r\n") + "\r\n");
  expect(run(["check", ...paths], { cwd }), 0, summary(0, 0));
  assert.deepEqual(parse(source.join("\n")).B, "line1\nline2 # kept\nline3");
});

test("syntax errors exit 2 with an empty stdout, for each flag and in source order", (t) => {
  const cwd = sandbox(t, {
    env: `A=1\nBROKEN ${SENTINEL}\nB="${SENTINEL}\nC=3\n`,
    example: `A=\n${SENTINEL}\nB=\nC=\n`,
  });
  expect(run(["check", ...paths], { cwd }), 2, "", [
    "ERROR syntax_invalid flag=--env line=2 reason=missing_assignment",
    "ERROR syntax_invalid flag=--env line=3 reason=unclosed_quote",
    "ERROR syntax_invalid flag=--example line=2 reason=missing_assignment",
  ]);

  writeFileSync(join(cwd, "env.input"), "A=1\n");
  writeFileSync(join(cwd, "env.example"), "A=\nB=\r\nC='x\r\nD=\n");
  expect(run(["check", ...paths], { cwd }), 2, "", [
    "ERROR syntax_invalid flag=--example line=3 reason=unclosed_quote",
  ]);
});

test("syntax errors win over config problems and are never capped", (t) => {
  const cwd = sandbox(t, {
    env: Array.from({ length: 120 }, (_, i) => `BAD${i}`).join("\n"),
    example: "A=\n",
    config: `{"version":1,"${SENTINEL}":`,
  });
  const lines = Array.from({ length: 120 }, (_, i) =>
    `ERROR syntax_invalid flag=--env line=${i + 1} reason=missing_assignment`);
  expect(run(["check", ...withConfig], { cwd }), 2, "", lines);
  // Unreadable inputs are reported before any syntax check, still as a single error.
  expect(run(["check", "--env", "FAKE_NONEXISTENT", "--example", "env.example"], { cwd }), 2, "", [
    "ERROR file_unreadable flag=--env reason=not_found",
  ]);
});

test("repeated names are warnings that keep the last line and the number of occurrences", (t) => {
  const cwd = sandbox(t, {
    env: `A=1\nA=2\nA=3\nB=1\nexport B=2\nc=1\nC=2\n`,
    example: "A=\nB=\nc=\nC=\n",
  });
  expect(run(["check", ...paths], { cwd }), 0, summary(0, 2), [
    "WARN duplicate A flag=--env line=3 count=3",
    "WARN duplicate B flag=--env line=5 count=2",
  ]);
  expect(run(["check", ...paths, "--strict"], { cwd }), 0, summary(0, 2), [
    "WARN duplicate A flag=--env line=3 count=3",
    "WARN duplicate B flag=--env line=5 count=2",
  ]);

  // Duplicates in the example, in both files, next to extra variables and strict.
  writeFileSync(join(cwd, "env.example"), "A=\nA=\nB=\r\nB=\r\nB=\r\n");
  writeFileSync(join(cwd, "env.input"), `A=1\nA=2\nB=1\nB=2\nX=1\nX=2\n`);
  expect(run(["check", ...paths], { cwd }), 0, summary(0, 6), [
    "WARN duplicate A flag=--env line=2 count=2",
    "WARN duplicate A flag=--example line=2 count=2",
    "WARN duplicate B flag=--env line=4 count=2",
    "WARN duplicate B flag=--example line=5 count=3",
    "WARN extra X",
    "WARN duplicate X flag=--env line=6 count=2",
  ]);
  expect(run(["check", ...paths, "--strict"], { cwd }), 1, summary(1, 5), [
    "ERROR extra X",
    "WARN duplicate A flag=--env line=2 count=2",
    "WARN duplicate A flag=--example line=2 count=2",
    "WARN duplicate B flag=--env line=4 count=2",
    "WARN duplicate B flag=--example line=5 count=3",
    "WARN duplicate X flag=--env line=6 count=2",
  ]);
});

test("the last assignment is the one validated and odd names are sanitized", (t) => {
  const cwd = sandbox(t, {
    env: "PORT=oops\nPORT=8080\nFAKE-NAME=1\nFAKE-NAME=2\n",
    example: "PORT=\nFAKE-NAME=\n",
    config: { version: 1, vars: { PORT: { type: "number" } } },
  });
  // Sorted by the real name, like every other diagnostic: "FAKE-NAME" < "PORT".
  expect(run(["check", ...withConfig], { cwd }), 0, summary(0, 2), [
    "WARN duplicate <invalid-name> flag=--env line=4 count=2",
    "WARN duplicate PORT flag=--env line=2 count=2",
  ]);
  writeFileSync(join(cwd, "env.input"), "PORT=8080\nPORT=oops\nFAKE-NAME=1\n");
  expect(run(["check", ...withConfig], { cwd }), 1, summary(1, 1), [
    "ERROR invalid PORT reason=not_a_number",
    "WARN duplicate PORT flag=--env line=2 count=2",
  ]);
});

test("syntax and duplicate diagnostics never expose lines, values, paths or stacks", (t) => {
  const cwd = sandbox(t, {
    env: `FAKE-${SENTINEL}=1\nFAKE-${SENTINEL}=2\n${SENTINEL} broken line\nQ="${SENTINEL}\n`,
    example: `FAKE-${SENTINEL}=\n`,
  });
  const result = run(["check", ...paths], { cwd });
  expect(result, 2, "", [
    "ERROR syntax_invalid flag=--env line=3 reason=missing_assignment",
    "ERROR syntax_invalid flag=--env line=4 reason=unclosed_quote",
  ]);
  writeFileSync(join(cwd, "env.input"), `FAKE-${SENTINEL}=1\nFAKE-${SENTINEL}=2\n`);
  expect(run(["check", ...paths], { cwd }), 0, summary(0, 1), [
    "WARN duplicate <invalid-name> flag=--env line=2 count=2",
  ]);
});

test("scanner agrees with dotenv.parse on a corpus and on seeded random inputs", () => {
  const corpus = [
    "A=1", "A = 1", "A: 1", "A:1", "export A=1", "export  A = 1", "exportA=1", "export=1",
    "export A", "A", "=", "=1", "A=\n", "A=\r\nB=2", "A='x", 'A="x', "A=`x", "A=\"x\"\nB='y'",
    "A=\"x\ny\"", "A='x\ny'\nB=1", "A=\"x\\\"\nB=2", "A=\"\\\"\"", "A=\"a\" # c\nB=2",
    "A=\"a\" junk\nB=2", "\uFEFFA=1", "A=1\u2028B=2", "A=1 #c\u2028B=2", "#A=1", "  #A=1\nB=2",
    "A:\nB=2", "A: \n B=3", "A=\n\"x\"", "A\n=1", "export\nA=1", "A=1\rB=2", "A=\"1\rB=2\"",
    "A-B=1", "A.B: 2", "1=1", "-=1", "A=b=c", "A==", "A=#x", "A= #x", "A:#x", "A: #x",
  ];
  let seed = 20260101;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const pieces = ["K", "=", ":", " ", "\t", "\n", "\r\n", "\r", "'", '"', "`", "\\", "#", "export ",
    "x", "A B", "-", ".", "\u2028", "\u2029", "\uFEFF", "\\\"", "# c", "\n#c\n", "é"];
  const generated = Array.from({ length: 3000 }, () => {
    let source = "";
    for (let i = 1 + Math.floor(random() * 14); i > 0; i--) source += pieces[Math.floor(random() * pieces.length)];
    return source;
  });
  for (const source of [...corpus, ...generated]) {
    const expected = Object.keys(parse(source)).sort();
    const actual = [...new Set(names(source))].sort();
    assert.deepEqual(actual, expected, JSON.stringify(source));
    if (scanDotenv(source).issues.length === 0) continue;
    assert.ok(scanDotenv(source).issues.every(({ line }) => Number.isInteger(line) && line >= 1));
  }
});

test("each reported issue matches what dotenv really did with that line", () => {
  // Unique names make every line's fate visible in dotenv's own result.
  const kinds = [
    ["ok", (i) => `K${i}=value${i}`],
    ["ok", (i) => `export K${i} = "v ${i}"`],
    ["ok", (i) => `K${i}: v # c`],
    ["ok", (i) => `K${i}="a\nb" # multi`],
    ["ok", (i) => `K${i}="x" junk`],
    ["ok", (i) => `# K${i}=1`],
    ["ok", () => ""],
    ["missing", (i) => `BROKEN${i}`],
    ["missing", (i) => `K${i} K${i}=1`],
    ["missing", (i) => `export K${i}`],
    ["unclosed", (i) => `K${i}="open`],
    ["unclosed", (i) => `K${i}='open # c`],
  ];
  let seed = 424242;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  for (let round = 0; round < 300; round++) {
    const lines = [];
    const expected = [];
    let line = 1;
    for (let i = 0; i < 1 + Math.floor(random() * 8); i++) {
      const [kind, make] = kinds[Math.floor(random() * kinds.length)];
      const text = make(i);
      if (kind === "missing") expected.push(issue(line, "missing_assignment"));
      if (kind === "unclosed") expected.push(issue(line, "unclosed_quote"));
      lines.push(text);
      line += text.split("\n").length;
    }
    const source = lines.join(["\n", "\r\n"][round % 2]) + (round % 3 === 0 ? "" : "\n");
    const scanned = scanDotenv(source);
    assert.deepEqual(scanned.issues, expected, JSON.stringify(source));
    const values = parse(source);
    for (const { line: at } of expected.filter(({ reason }) => reason === "unclosed_quote")) {
      const name = scanned.entries.find((entry) => entry.line === at).name;
      assert.match(values[name], /^["'`]/, "dotenv keeps the stray quote in the value");
    }
    for (const { name } of scanned.entries) assert.ok(name in values);
    assert.deepEqual([...new Set(names(source))].sort(), Object.keys(values).sort());
  }
});

test("scanner time stays linear on adversarial inputs", () => {
  const n = 40000;
  const inputs = [
    ['A="' + '\\"#'.repeat(n), []],
    ['A="' + '\\" '.repeat(n) + "x", []],
    ['A="' + '\\"'.repeat(n), []],
    ['A="x\n'.repeat(n), Array.from({ length: n }, (_, i) => issue(i + 1, "unclosed_quote"))],
    ["A=1\n".repeat(n) + "\n".repeat(n) + "BAD", [issue(2 * n + 1, "missing_assignment")]],
    ["A" + " ".repeat(n) + "\n".repeat(n) + "B=1", [issue(1, "missing_assignment")]],
    ["#".repeat(n) + "\n" + "export ".repeat(n) + "A", [issue(2, "missing_assignment")]],
  ];
  for (const [source, expected] of inputs) {
    const started = process.hrtime.bigint();
    const { issues } = scanDotenv(source);
    const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
    assert.deepEqual(issues, expected);
    assert.ok(elapsedMs < 1000, `scan took ${elapsedMs.toFixed(0)} ms for ${JSON.stringify(source.slice(0, 20))}`);
  }
});

// ---- --format json (schema v1) ----

const ISSUE_KEYS = ["level", "code", "name", "flag", "line", "reason", "count"];
const REPORT_KEYS = ["schemaVersion", "status", "exitCode", "summary", "issues"];
const issueOf = (level, code, fields = {}) => ({
  level, code, name: null, flag: null, line: null, reason: null, count: null, ...fields,
});

// Runs a command in json mode and checks the envelope: one line on stdout, empty stderr.
function runJson(args, options) {
  const result = run([...args, "--format", "json"], options);
  assert.equal(result.stderr, "", "json mode never writes to stderr");
  assert.match(result.stdout, /^[^\n]+\n$/, "exactly one line on stdout");
  assert.doesNotMatch(result.stdout, /FAKE_|fake_|80abc|ZodError|Expected|node:|\/Users|\/home|\x1b/);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(report), REPORT_KEYS);
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.exitCode, result.status);
  assert.equal(report.status, ["ok", "failed", "error"][result.status]);
  assert.deepEqual(Object.keys(report.summary), ["errors", "warnings"]);
  for (const entry of report.issues) assert.deepEqual(Object.keys(entry), ISSUE_KEYS);
  assert.deepEqual(report.summary, {
    errors: report.issues.filter(({ level }) => level === "error").length,
    warnings: report.issues.filter(({ level }) => level === "warning").length,
  });
  return report;
}

test("--format text and the default give identical bytes", (t) => {
  const cwd = sandbox(t, { env: "A=1\nA=2\nX=1\n", example: "A=\nB=\n" });
  const scenarios = [
    ["check", ...paths],
    ["check", ...paths, "--strict"],
    ["check", "--env", "FAKE_NONEXISTENT", "--example", "env.example"],
    ["check", ...paths, "--config", "FAKE_NONEXISTENT"],
    ["check", "--env"],
    ["--help"],
    ["--version"],
  ];
  for (const args of scenarios) {
    const plain = run(args, { cwd });
    for (const flagged of [[...args, "--format", "text"], ["--format", "text", ...args]]) {
      const text = run(flagged, { cwd });
      assert.deepEqual(
        [text.status, text.stdout, text.stderr], [plain.status, plain.stdout, plain.stderr],
        JSON.stringify(args),
      );
    }
  }
});

test("json reports ok, failed and error with the same exit codes as text", () => {
  const base = ["check", "--example", "fixtures/.env.example", "--config", "env-guard.config.json"];
  assert.deepEqual(runJson([...base, "--env", "fixtures/.env.valid.fake"]), {
    schemaVersion: 1, status: "ok", exitCode: 0, summary: { errors: 0, warnings: 0 }, issues: [],
  });

  assert.deepEqual(runJson([...base, "--env", "fixtures/.env.invalid.fake"]), {
    schemaVersion: 1,
    status: "failed",
    exitCode: 1,
    summary: { errors: 2, warnings: 1 },
    issues: [
      issueOf("error", "missing", { name: "DB_PASSWORD" }),
      issueOf("error", "invalid", { name: "PORT", reason: "not_a_number" }),
      issueOf("warning", "extra", { name: "LEGACY_FLAG" }),
    ],
  });

  assert.deepEqual(runJson([...base, "--env", "fixtures/.env.invalid.fake", "--strict"]).issues, [
    issueOf("error", "missing", { name: "DB_PASSWORD" }),
    issueOf("error", "extra", { name: "LEGACY_FLAG" }),
    issueOf("error", "invalid", { name: "PORT", reason: "not_a_number" }),
  ]);

  assert.equal(
    run([...base, "--env", "FAKE_NONEXISTENT", "--format", "json"]).stdout,
    '{"schemaVersion":1,"status":"error","exitCode":2,"summary":{"errors":1,"warnings":0},' +
    '"issues":[{"level":"error","code":"file_unreadable","name":null,"flag":"--env","line":null,' +
    '"reason":"not_found","count":null}]}\n',
  );
});

test("json warnings keep exit 0 and carry line and count for duplicates", () => {
  const base = ["check", "--example", "fixtures/.env.example", "--config", "env-guard.config.json"];
  for (const extra of [[], ["--strict"]]) {
    assert.deepEqual(runJson([...base, "--env", "fixtures/.env.dup.fake", ...extra]), {
      schemaVersion: 1,
      status: "ok",
      exitCode: 0,
      summary: { errors: 0, warnings: 1 },
      issues: [issueOf("warning", "duplicate", { name: "PORT", flag: "--env", line: 4, count: 2 })],
    });
  }
});

test("json reports syntax, file, config and usage errors as status error", (t) => {
  const cwd = sandbox(t, {
    env: `A=1\nBROKEN ${SENTINEL}\nB="${SENTINEL}\n`,
    example: `A=\nB=\n${SENTINEL}\n`,
  });
  const report = runJson(["check", ...withConfig], { cwd });
  assert.equal(report.status, "error");
  assert.deepEqual(report.issues, [
    issueOf("error", "syntax_invalid", { flag: "--env", line: 2, reason: "missing_assignment" }),
    issueOf("error", "syntax_invalid", { flag: "--env", line: 3, reason: "unclosed_quote" }),
    issueOf("error", "syntax_invalid", { flag: "--example", line: 3, reason: "missing_assignment" }),
  ]);
  assert.deepEqual(report.summary, { errors: 3, warnings: 0 });

  writeFileSync(join(cwd, "env.input"), "A=1\n");
  writeFileSync(join(cwd, "env.example"), "A=\n");
  writeFileSync(join(cwd, "rules.json"), `{"version":2,"${SENTINEL}":`);
  assert.deepEqual(runJson(["check", ...withConfig], { cwd }).issues, [
    issueOf("error", "config_invalid", { flag: "--config", reason: "invalid_json" }),
  ]);

  mkdirSync(join(cwd, "FAKE_DIRECTORY"));
  const args = [...withConfig];
  args[args.indexOf("--example") + 1] = "FAKE_DIRECTORY";
  assert.deepEqual(runJson(["check", ...args], { cwd }).issues, [
    issueOf("error", "file_unreadable", { flag: "--example", reason: "not_a_file" }),
  ]);

  for (const [args, fields] of [
    [[], { reason: "unknown_flag" }],
    [["check"], { reason: "missing_flag", flag: "--env" }],
    [["check", "--env", "FAKE_PATH"], { reason: "missing_flag", flag: "--example" }],
    [["check", "--env", "--example", "FAKE_PATH"], { reason: "missing_value", flag: "--env" }],
    [["check", ...paths, "--bogus", SENTINEL], { reason: "unknown_flag" }],
    [["check", ...paths, "--strict", "--strict"], { reason: "unknown_flag" }],
  ]) {
    assert.deepEqual(runJson(args, { cwd }).issues, [issueOf("error", "usage", fields)], JSON.stringify(args));
  }
});

test("json keeps __proto__ and sanitizes names; internal and parser failures stay json", (t) => {
  const cwd = sandbox(t, {
    env: `FAKE-NAME=1\nFAKE-NAME=2\nexport __proto__=${SENTINEL}\nZ_EXTRA=1\n`,
    example: "KNOWN=\n__proto__=\n",
  });
  const report = runJson(["check", ...paths], { cwd });
  assert.deepEqual(report.issues, [
    issueOf("error", "missing", { name: "KNOWN" }),
    issueOf("warning", "extra", { name: "<invalid-name>" }),
    issueOf("warning", "duplicate", { name: "<invalid-name>", flag: "--env", line: 2, count: 2 }),
    issueOf("warning", "extra", { name: "Z_EXTRA" }),
  ]);

  const preload = join(cwd, "preload.cjs");
  writeFileSync(preload, `
    const dotenv = require(${JSON.stringify(require.resolve("dotenv"))});
    const parse = dotenv.parse;
    dotenv.parse = (source) => {
      if (source.includes("FAKE_FAIL_PARSE")) throw new Error("FAKE_PARSE_ERROR");
      return parse(source);
    };
    const get = Map.prototype.get;
    Map.prototype.get = function (key) {
      if (key === "TRIGGER") throw new Error("FAKE_INTERNAL_SECRET at /Users/x");
      return get.call(this, key);
    };
  `);
  const spawn = (extra) => spawnSync(process.execPath, ["--require", preload, bin, "check", ...paths, ...extra], {
    cwd, env: inheritedEnv, encoding: "utf8", timeout: 5000,
  });
  writeFileSync(join(cwd, "env.input"), "KNOWN=FAKE_FAIL_PARSE\n");
  writeFileSync(join(cwd, "env.example"), "KNOWN=\n");
  let failed = spawn(["--format", "json"]);
  assert.equal(failed.status, 2);
  assert.equal(failed.stderr, "");
  assert.deepEqual(JSON.parse(failed.stdout).issues, [
    issueOf("error", "env_parse_failed", { flag: "--env" }),
  ]);

  writeFileSync(join(cwd, "env.input"), "TRIGGER=1\n");
  writeFileSync(join(cwd, "env.example"), "TRIGGER=\n");
  failed = spawn(["--format", "json"]);
  assert.equal(failed.status, 2);
  assert.equal(failed.stderr, "");
  assert.doesNotMatch(failed.stdout, /FAKE_|\/Users| at /);
  assert.deepEqual(JSON.parse(failed.stdout).issues, [issueOf("error", "internal_error")]);
  failed = spawn([]);
  expect(failed, 2, "", ["ERROR internal_error"]);
});

test("json lists every issue without a cap and in the order of the text lines", (t) => {
  const cwd = sandbox(t, {
    env: Array.from({ length: 120 }, (_, i) => `BAD${i}`).join("\n"),
    example: "A=\n",
  });
  const report = runJson(["check", ...paths], { cwd });
  assert.equal(report.issues.length, 120);
  assert.deepEqual(report.summary, { errors: 120, warnings: 0 });
  assert.equal(report.issues[119].line, 120);

  writeFileSync(join(cwd, "env.input"), `Z=1\nA_EXTRA=1\nA_EXTRA=2\n`);
  writeFileSync(join(cwd, "env.example"), "M=\nB=\n");
  const json = runJson(["check", ...paths], { cwd });
  const text = run(["check", ...paths], { cwd });
  const asText = ({ level, code, name, flag, line, count }) =>
    [level === "error" ? "ERROR" : "WARN", code, name,
      ...(flag === null ? [] : [`flag=${flag}`, `line=${line}`, `count=${count}`])].join(" ");
  assert.equal(text.stderr, json.issues.map(asText).join("\n") + "\n");
});

test("an invalid --format is a text usage error, a valid one is chosen first", (t) => {
  const cwd = sandbox(t, { env: "A=1\n", example: "A=\n" });
  const invalid = "ERROR usage reason=invalid_format flag=--format";
  for (const args of [
    ["check", ...paths, "--format", "xml"],
    ["check", ...paths, "--format", "JSON"],
    ["check", ...paths, "--format", ""],
    ["check", ...paths, "--format"],
    ["check", ...paths, "--format", "--strict"],
    ["check", ...paths, "--format", "json", "--format", "json"],
    ["check", ...paths, "--format", "json", "--format", "text"],
    ["check", ...paths, "--format", "x", "--format", SENTINEL],
    ["--format", "xml"],
    ["--help", "--format", "xml"],
  ]) {
    expect(run(args, { cwd }), 2, "", [invalid]);
  }
  expect(run(["check", ...paths, "--format=json"], { cwd }), 2, "", ["ERROR usage reason=unknown_flag"]);

  for (const args of [["--help", "--format", "json"], ["--format", "json", "--version"]]) {
    const result = run(args, { cwd });
    assert.equal(result.status, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, run([args.includes("--help") ? "--help" : "--version"], { cwd }).stdout);
  }
  assert.deepEqual(runJson([], { cwd }).issues, [issueOf("error", "usage", { reason: "unknown_flag" })]);
  assert.equal(runJson(["check", ...paths], { cwd }).status, "ok");
  assert.equal(JSON.parse(run(["--format", "json", "check", ...paths], { cwd }).stdout).status, "ok");
});

test("json never exposes values, raw lines, paths or the sentinel", (t) => {
  const cwd = sandbox(t, {
    env: `FAKE-${SENTINEL}=1\nFAKE-${SENTINEL}=2\n${SENTINEL} oops\nQ="${SENTINEL}\nPORT=${SENTINEL}\n`,
    example: `FAKE-${SENTINEL}=\nPORT=\n`,
    config: { version: 1, vars: { PORT: { type: "number" } } },
  });
  for (const mutate of [
    () => {},
    () => writeFileSync(join(cwd, "env.input"), `FAKE-${SENTINEL}=1\nFAKE-${SENTINEL}=2\nPORT=${SENTINEL}\n`),
    () => writeFileSync(join(cwd, "env.input"), `FAKE-${SENTINEL}=1\nPORT=1\nX-${SENTINEL}=1\n`),
  ]) {
    mutate();
    const result = run(["check", ...withConfig, "--format", "json"], { cwd });
    assert.equal(result.stderr, "");
    assert.ok(!result.stdout.includes(SENTINEL), "sentinel leaked");
    assert.doesNotMatch(result.stdout, /FAKE_DIR_SECRET|env\.input|\/tmp|\/var|\/Users/);
    JSON.parse(result.stdout);
  }
});

test("150000 syntax errors are reported in full in text and json, quickly", (t) => {
  const total = 150000;
  const cwd = sandbox(t, { env: "BAD\n".repeat(total), example: "A=\n" });
  // The output is tens of MB: use a big buffer and never print it on failure.
  const big = (args) => {
    const result = spawnSync(process.execPath, [bin, ...args], {
      cwd, env: inheritedEnv, encoding: "utf8", timeout: 20000, maxBuffer: 256 * 1024 * 1024,
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return result;
  };

  let started = Date.now();
  const json = big(["check", ...paths, "--format", "json"]);
  assert.ok(Date.now() - started < 2000, "json run took 2 s or more");
  assert.equal(json.status, 2);
  assert.equal(json.stderr, "");
  const report = JSON.parse(json.stdout);
  assert.equal(report.status, "error");
  assert.equal(report.exitCode, 2);
  assert.deepEqual(report.summary, { errors: total, warnings: 0 });
  assert.equal(report.issues.length, total);
  assert.ok(report.issues.every(({ code, reason }) => code === "syntax_invalid" && reason === "missing_assignment"));
  assert.equal(report.issues[0].line, 1);
  assert.equal(report.issues[total - 1].line, total);

  started = Date.now();
  const text = big(["check", ...paths]);
  assert.ok(Date.now() - started < 2000, "text run took 2 s or more");
  assert.equal(text.status, 2);
  assert.equal(text.stdout, "");
  const lines = text.stderr.split("\n");
  assert.equal(lines.pop(), "", "stderr ends with a newline");
  assert.equal(lines.length, total);
  assert.ok(lines.every((line) => line.startsWith("ERROR syntax_invalid flag=--env line=")));
  assert.equal(lines[total - 1], `ERROR syntax_invalid flag=--env line=${total} reason=missing_assignment`);
});
