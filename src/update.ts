import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, accessSync, readFileSync, realpathSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { Effect, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import lockfile from "proper-lockfile";
import semver from "semver";
import { CliError } from "./errors.js";
import { packageDirectory, version } from "./package-info.js";

const registry = "https://registry.npmjs.org/";
const packageName = "wallbit-cli";
const checkInterval = 24 * 60 * 60 * 1000;
const windows = process.platform === "win32";
const run = promisify(execFile);
const semverVersion = Schema.String.check(Schema.makeFilter(
  value => semver.valid(value) !== null,
  { message: "Expected a semantic version" }
));
const stableVersion = semverVersion.check(Schema.makeFilter(
  value => semver.valid(value) === value && semver.prerelease(value) === null,
  { message: "Expected a stable semantic version" }
));
const manifest = Schema.Struct({ name: Schema.Literal(packageName), version: stableVersion });
const decodeManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({
  name: Schema.Literal(packageName),
  version: semverVersion
})));
const stateName = createHash("sha256").update(packageDirectory).digest("hex").slice(0, 16);

function stateDirectory() {
  const cache = process.env.XDG_CACHE_HOME || (windows ? process.env.LOCALAPPDATA : undefined);
  return join(cache && isAbsolute(cache) ? cache : join(homedir(), ".cache"), packageName, stateName);
}

function globalPrefix() {
  const modules = dirname(packageDirectory);
  if (basename(packageDirectory) !== packageName || basename(modules) !== "node_modules") return;
  const parent = dirname(modules);
  if (!windows && basename(parent) !== "lib") return;
  const prefix = windows ? parent : dirname(parent);
  const bin = windows ? join(prefix, "wallbit.cmd") : join(prefix, "bin", "wallbit");
  try {
    if (windows) {
      const shim = readFileSync(bin, "utf8");
      const target = /"%dp0%\\([^"\r\n]+)"\s+%\*\s*$/i.exec(shim)?.[1];
      if (!target || realpathSync(resolve(prefix, target)) !== realpathSync(join(packageDirectory, "dist", "cli.js"))) return;
    } else if (realpathSync(bin) !== realpathSync(join(packageDirectory, "dist", "cli.js"))) {
      return;
    }
    return prefix;
  } catch {
    return undefined;
  }
}

function updateEnvironment() {
  const env: NodeJS.ProcessEnv = {};
  for (const name of [
    "HOME", "USERPROFILE", "SYSTEMROOT", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP",
    "TMPDIR", "XDG_CACHE_HOME", "LANG", "LC_ALL"
  ]) env[name] = process.env[name];
  env.PATH = [dirname(process.execPath), process.env.PATH].filter(Boolean).join(delimiter);
  return env;
}

function due(directory: string) {
  try {
    const stamp = statSync(join(directory, "last-check"), { throwIfNoEntry: false });
    const elapsed = stamp === undefined ? Infinity : Date.now() - stamp.mtimeMs;
    return elapsed < 0 || elapsed >= checkInterval;
  } catch {
    return false;
  }
}

function updateError(message: string) {
  return new CliError({ code: "UPDATE_FAILED", message });
}

const latestVersion = Effect.gen(function*() {
  const http = yield* HttpClient.HttpClient;
  const response = yield* http.get(`${registry}${packageName}/latest`);
  if (response.status !== 200) {
    return yield* updateError(`npm returned HTTP ${response.status} while checking for updates.`);
  }
  const metadata = yield* HttpClientResponse.schemaBodyJson(manifest)(response);
  return metadata.version;
}).pipe(
  Effect.scoped,
  Effect.timeout("5 seconds"),
  Effect.mapError(error => error instanceof CliError ? error : updateError("Could not check npm for a stable Wallbit CLI release."))
);

const readInstalled = Effect.tryPromise({
  try: () => readFile(join(packageDirectory, "package.json"), "utf8"),
  catch: () => updateError("Could not read the installed Wallbit CLI version.")
}).pipe(
  Effect.flatMap(decodeManifest),
  Effect.map(({ version }) => version),
  Effect.mapError(() => updateError("Could not read the installed Wallbit CLI version."))
);

const installVersion = Effect.fnUntraced(function*(prefix: string, directory: string, latest: string, lock: AbortSignal) {
  const installArgs = [
    "install", "--global", "--prefix", prefix, "--registry", registry,
    "--ignore-scripts", "--no-audit", "--no-fund", "--prefer-online", "--fetch-retries=0",
    "--userconfig", windows ? "NUL" : "/dev/null",
    "--globalconfig", join(directory, "unused-global-npmrc"),
    `${packageName}@${latest}`
  ];
  // On Windows npm is a command shim; invoking the JS entry with Node avoids shell quoting.
  const npm = windows ? process.execPath : "npm";
  const args = windows ? [
    join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"), ...installArgs
  ] : installArgs;
  yield* Effect.tryPromise({
    try: signal => run(npm, args, {
      signal: AbortSignal.any([signal, lock]), cwd: directory, env: updateEnvironment(), timeout: 120000
    }),
    catch: () => updateError("npm could not update this installation. Try npm install -g wallbit-cli with the same npm prefix.")
  });
  const installed = yield* readInstalled;
  if (installed !== latest) return yield* updateError("npm finished but the running installation was not updated.");
});

const acquireLock = Effect.tryPromise({
  try: async () => {
    const modules = dirname(packageDirectory);
    const controller = new AbortController();
    const release = await lockfile.lock(modules, {
      lockfilePath: join(modules, `.${packageName}-update.lock`),
      stale: 180000,
      update: 30000,
      retries: 0,
      onCompromised: () => controller.abort()
    });
    return { release, signal: controller.signal };
  },
  catch: error => error instanceof Error && "code" in error && error.code === "ELOCKED"
    ? new CliError({ code: "UPDATE_IN_PROGRESS", message: "Another Wallbit CLI update is already running." })
    : updateError("Could not lock this npm installation for update. Check permissions for the global npm prefix.")
});

export const update = Effect.fnUntraced(function*(mode: "check" | "manual" | "auto") {
  if (mode === "check") {
    const latest = yield* latestVersion;
    return {
      status: semver.gt(latest, version) ? "available" : "current",
      installedVersion: version,
      latestVersion: latest,
      canSelfUpdate: globalPrefix() !== undefined
    };
  }

  const prefix = globalPrefix();
  if (prefix === undefined) {
    return yield* new CliError({
      code: "UNSUPPORTED_INSTALLATION",
      message: "Self-update requires a global npm install. Install the latest CLI with npm install -g wallbit-cli, or update it with the package manager you used."
    });
  }
  const directory = stateDirectory();
  return yield* Effect.acquireUseRelease(
    acquireLock,
    ({ signal }) => Effect.gen(function*() {
      if (mode === "auto" && !due(directory)) return { status: "skipped" };
      yield* Effect.tryPromise({
        try: async () => {
          await mkdir(directory, { recursive: true, mode: 0o700 });
          await writeFile(join(directory, "last-check"), "", { mode: 0o600 });
        },
        catch: () => updateError("Could not record the Wallbit CLI update check.")
      });
      const installedVersion = yield* readInstalled;
      const latest = yield* latestVersion;
      if (!semver.gt(latest, installedVersion)) return { status: "current", installedVersion, latestVersion: latest };
      yield* installVersion(prefix, directory, latest, signal);
      return { status: "updated", installedVersion: latest, previousVersion: installedVersion };
    }),
    ({ release }) => Effect.promise(() => release().catch(() => {}))
  );
});

export function scheduleAutoUpdate() {
  if (process.env.WALLBIT_AUTO_UPDATE === "0" || process.env.CI || !due(stateDirectory())) return;
  const prefix = globalPrefix();
  if (prefix === undefined) return;
  try {
    accessSync(dirname(packageDirectory), constants.W_OK);
    const worker = spawn(process.execPath, [join(packageDirectory, "dist", "update-worker.js")], {
      cwd: homedir(),
      env: updateEnvironment(),
      stdio: "ignore",
      detached: true,
      windowsHide: true
    });
    worker.on("error", () => {});
    worker.unref();
  } catch {
    // An unavailable updater should never affect a Wallbit operation.
  }
}
