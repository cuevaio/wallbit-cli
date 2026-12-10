#!/usr/bin/env node
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { Effect, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { send } from "./client.js";
import { CliError, exitCodes } from "./errors.js";
import { describe, operations, origin, plan } from "./operations.js";
import { version } from "./package-info.js";
import { installSkill, skillInfo } from "./skill-install.js";
import { scheduleAutoUpdate, update } from "./update.js";

const schemaVersion = 1;
const jsonInput = Schema.fromJsonString(Schema.Unknown);
const numericFlag = Schema.fromJsonString(Schema.Finite);
const catalog = new Map(operations.map(operation => [operation.command, operation]));
const localCommands = [
  { command: "update --check", title: "Check npm for a newer CLI version" },
  { command: "update", title: "Install the latest stable CLI update" },
  { command: "skill install", title: "Install the bundled Wallbit agent skill" }
];

function usage(message: string) {
  return new CliError({ code: "USAGE", message });
}

function writeJson(stream: NodeJS.WritableStream, value: unknown) {
  stream.write(`${JSON.stringify(value)}\n`);
}

function help() {
  const skill = skillInfo();
  return [
    "Wallbit CLI — agent-first access to the Wallbit public API",
    "",
    "  wallbit commands                    List operations as JSON",
    "  wallbit describe <group> <action>   Show flags, scope and JSON input schema",
    "  wallbit <group> <action> [flags]     Call an operation",
    "  wallbit --version                   Print the installed version",
    ...localCommands.map(({ command, title }) => `  wallbit ${command.padEnd(27)} ${title}`),
    "",
    "Use named flags or --input '<json>' (use --input - for stdin).",
    "Writes require exactly one of --dry-run (offline) or --execute (live).",
    "Set WALLBIT_API_KEY or WALLBIT_API_KEY_FILE for live requests. Output is JSON by default.",
    ...(!skill.installed ? [`Install the agent skill with ${skill.installCommand}.`] : []),
    "",
    ...operations.map(operation => `  ${operation.command.padEnd(23)} ${operation.title}`)
  ].join("\n");
}

const program = Effect.fnUntraced(function*(args: readonly string[]) {
  const [group, action, ...flags] = args;
  if (args.length === 1 && group === "--help") return help();
  if (args.length === 1 && group === "--version") return version;
  if (args.length === 0 || (args.length === 1 && group === "commands")) {
    return {
      origin,
      version,
      localCommands,
      skill: skillInfo(),
      operations: operations.map(({ command, title, effect, scope }) => ({ command, title, effect, scope }))
    };
  }

  if (group === "update") {
    if (args.length === 2 && action === "--help") {
      return "Usage: wallbit update [--check]\n\n--check reports the latest stable version without installing it.";
    }
    if (args.length === 1) return { command: "update", ...yield* update("manual") };
    if (args.length === 2 && action === "--check") return { command: "update --check", ...yield* update("check") };
    return yield* usage("Use wallbit update or wallbit update --check.");
  }
  if (group === "skill") {
    if (args.length === 2 && action === "install") return { command: "skill install", ...yield* installSkill };
    if ((args.length === 2 && action === "--help") ||
      (args.length === 3 && action === "install" && flags[0] === "--help")) {
      return "Usage: wallbit skill install\n\nInstalls the bundled skill in ~/.agents/skills without replacing an existing copy.";
    }
    return yield* usage("Use wallbit skill install.");
  }
  if (group === "describe") {
    const operation = args.length === 3 ? catalog.get(`${action} ${flags[0]}`) : undefined;
    if (!operation) return yield* usage("Use wallbit describe <group> <action> with a command from wallbit commands.");
    return describe(operation);
  }
  const operation = catalog.get(`${group} ${action}`);
  if (!operation) return yield* usage("Unknown command. Run wallbit commands or wallbit --help.");
  const descriptor = describe(operation);
  if (flags.length === 1 && flags[0] === "--help") {
    return [
      `${descriptor.title}\n`,
      `Usage: wallbit ${descriptor.command} [flags]`,
      ...descriptor.flags.map(flag => `  --${flag.name} <${flag.type}>`),
      "  --input <json|->",
      ...(descriptor.requiresExecute ? ["  --dry-run | --execute"] : []),
      "",
      `Run wallbit describe ${descriptor.command} for required fields and allowed values.`
    ].join("\n");
  }

  const options: Record<string, { type: "string" | "boolean" }> = {
    input: { type: "string" },
    ...(descriptor.requiresExecute ? { "dry-run": { type: "boolean" }, execute: { type: "boolean" } } : {}),
    ...Object.fromEntries(descriptor.flags.map(flag => [flag.name, { type: "string" }]))
  };
  const { values, tokens } = yield* Effect.try({
    try: () => parseArgs({ args: flags, options, tokens: true, allowPositionals: false, strict: true }),
    catch: () => usage(`Unknown or malformed argument. Run wallbit describe ${descriptor.command}.`)
  });
  const names = tokens.flatMap(token => token.kind === "option" ? [token.name] : []);
  if (new Set(names).size !== names.length) return yield* usage("Pass each flag at most once.");

  const dryRun = values["dry-run"] === true;
  const execute = values.execute === true;
  if (descriptor.requiresExecute && dryRun === execute) {
    return yield* new CliError({ code: "EXECUTION_REQUIRED", message: "Specify exactly one of --dry-run or --execute." });
  }

  const inputFlag = values.input;
  const namedFlags = descriptor.flags.filter(flag => Object.hasOwn(values, flag.name));
  let input: unknown;
  if (typeof inputFlag === "string") {
    if (namedFlags.length > 0) return yield* usage("Use --input or named flags, not both.");
    if (inputFlag === "-" && process.stdin.isTTY) return yield* usage("Pipe a JSON object into --input -.");
    const source = inputFlag === "-" ? yield* Effect.tryPromise({
      try: () => text(process.stdin),
      catch: () => usage("Could not read JSON from stdin.")
    }) : inputFlag;
    input = yield* Schema.decodeUnknownEffect(jsonInput)(source).pipe(
      Effect.mapError(() => new CliError({ code: "INVALID_INPUT", message: "--input must contain valid JSON." }))
    );
  } else {
    const fields: Record<string, string | number> = {};
    for (const { key, name, type } of namedFlags) {
      const value = values[name];
      if (typeof value !== "string") return yield* usage(`Expected a value for --${name}.`);
      fields[key] = type === "number" ? yield* Schema.decodeUnknownEffect(numericFlag)(value).pipe(
        Effect.mapError(() => new CliError({ code: "INVALID_INPUT", message: `--${name} must be a finite JSON number.` }))
      ) : value;
    }
    input = fields;
  }
  const decoded = yield* Schema.decodeUnknownEffect(operation.input)(input, {
    onExcessProperty: "error",
    errors: "all"
  }).pipe(Effect.mapError(error => new CliError({
    code: "INVALID_INPUT",
    message: `Invalid input for ${descriptor.command}.`,
    details: error.message.slice(0, 2000)
  })));
  const request = plan(operation, decoded);
  if (dryRun) {
    return {
      dryRun: true,
      command: operation.command,
      effect: operation.effect,
      request: { method: request.method, url: request.url.href, body: request.body }
    };
  }
  if (descriptor.requiresExecute && process.env.WALLBIT_READ_ONLY === "1") {
    return yield* new CliError({ code: "READ_ONLY", message: "WALLBIT_READ_ONLY=1 disables live writes." });
  }
  const response = yield* send(request).pipe(
    Effect.ensuring(Effect.sync(scheduleAutoUpdate))
  );
  if (process.stdout.isTTY && process.stderr.isTTY) {
    const skill = skillInfo();
    if (!skill.installed) process.stderr.write(`Install the Wallbit agent skill with ${skill.installCommand}.\n`);
  }
  return { command: operation.command, ...response };
});

await Effect.runPromise(program(process.argv.slice(2)).pipe(
  Effect.provide(FetchHttpClient.layer),
  Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual", credentials: "omit" }),
  Effect.withTracerEnabled(false),
  Effect.matchCause({
    onSuccess: result => {
      if (typeof result === "string") process.stdout.write(`${result}\n`);
      else writeJson(process.stdout, { ok: true, schemaVersion, ...result });
    },
    onFailure: cause => {
      const first = cause.reasons[0];
      const error = first?._tag === "Fail" && first.error instanceof CliError
        ? first.error
        : new CliError({ code: "INTERNAL_ERROR", message: "Unexpected CLI failure." });
      const { code, message, details } = error;
      writeJson(process.stderr, { ok: false, schemaVersion, error: { code, message, details } });
      process.exitCode = exitCodes[code];
    }
  })
));
