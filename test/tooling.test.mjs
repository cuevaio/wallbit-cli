import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import lockfile from "proper-lockfile";

const source = fileURLToPath(new URL("../", import.meta.url));
const cli = join(source, "dist", "cli.js");
const registry = fileURLToPath(new URL("./fixtures/registry.mjs", import.meta.url));
const bundled = join(source, "skills", "wallbit", "SKILL.md");
const { version } = JSON.parse(await readFile(join(source, "package.json"), "utf8"));

async function sandbox(t) {
  const root = await mkdtemp(join(tmpdir(), "wallbit-test-"));
  const home = join(root, "home");
  await mkdir(home);
  t.after(() => rm(root, { recursive: true, force: true }));
  return {
    root,
    home,
    execute(args, { response = "offline", entry = cli, cwd = root, cache = join(root, "cache") } = {}) {
      const result = spawnSync(process.execPath, ["--import", registry, entry, ...args], {
        cwd,
        env: {
          ...process.env, HOME: home, USERPROFILE: home, XDG_CACHE_HOME: cache,
          XDG_CONFIG_HOME: join(root, "config"), MOCK_NPM: response, WALLBIT_API_KEY: "fixture-key",
          NODE_OPTIONS: ""
        },
        encoding: "utf8",
        timeout: 10000
      });
      assert.ifError(result.error);
      assert.equal(result.signal, null);
      return result;
    }
  };
}

function output(result) {
  assert.equal(result.status === 0 ? result.stderr : result.stdout, "");
  const data = JSON.parse(result.stdout || result.stderr);
  assert.equal(data.ok, result.status === 0);
  assert.equal(data.schemaVersion, 1);
  return data;
}

test("discovers local tools and installs the matching bundled skill offline", async t => {
  const { home, execute } = await sandbox(t);
  const target = join(home, ".agents", "skills", "wallbit", "SKILL.md");
  const status = output(execute(["commands"]));
  assert.equal(status.skill.installed, false);
  assert.equal(status.skill.installCommand, "wallbit skill install");
  assert.deepEqual(status.localCommands.map(({ command }) => command), ["update --check", "update", "skill install"]);
  assert.match(execute(["--help"]).stdout, /Install the agent skill with wallbit skill install/);

  const install = output(execute(["skill", "install"]));
  assert.equal(install.status, "installed");
  assert.equal(install.path, target);
  assert.equal(await readFile(target, "utf8"), await readFile(bundled, "utf8"));
  assert.equal(output(execute(["commands"])).skill.installed, true);
  assert.doesNotMatch(execute(["--help"]).stdout, /Install the agent skill with wallbit skill install/);

  await writeFile(target, "User edits");
  assert.equal(output(execute(["skill", "install"])).status, "already-installed");
  assert.equal(await readFile(target, "utf8"), "User edits");
});

test("recognizes a project-installed skill from a nested working directory", async t => {
  const { root, execute } = await sandbox(t);
  const nested = join(root, ".agents", "skills", "wallbit");
  await mkdir(nested, { recursive: true });
  await cp(bundled, join(nested, "SKILL.md"));
  const cwd = join(root, "packages", "tool");
  await mkdir(cwd, { recursive: true });
  assert.equal(output(execute(["commands"], { cwd })).skill.installed, true);
});

test("checks the stable npm version without sending the Wallbit key or changing the install", async t => {
  const { execute } = await sandbox(t);
  const result = output(execute(["update", "--check"], { response: "99.0.0" }));
  assert.equal(result.status, "available");
  assert.equal(result.installedVersion, version);
  assert.equal(result.latestVersion, "99.0.0");
  assert.equal(result.canSelfUpdate, false);
  assert.equal(output(execute(["update", "--check"], { response: "0.0.1" })).status, "current");
  for (const response of ["unavailable", "prerelease", "unexpected"]) {
    assert.equal(output(execute(["update", "--check"], { response })).error.code, "UPDATE_FAILED");
  }
  assert.equal(output(execute(["update"])).error.code, "UNSUPPORTED_INSTALLATION");
});

test("update worker respects the cooldown and locks the global installation across cache roots", async t => {
  const { root, execute } = await sandbox(t);
  const prefix = join(root, "prefix");
  const windows = process.platform === "win32";
  const modules = join(prefix, windows ? "" : "lib", "node_modules");
  const installed = join(modules, "wallbit-cli");
  await mkdir(installed, { recursive: true });
  await cp(join(source, "dist"), join(installed, "dist"), { recursive: true });
  await cp(join(source, "package.json"), join(installed, "package.json"));
  await symlink(join(source, "node_modules"), join(installed, "node_modules"), "junction");
  const entry = join(installed, "dist", "cli.js");
  if (windows) {
    const shim = join(prefix, "wallbit.cmd");
    await writeFile(shim, '@echo off\r\n"%dp0%\\node_modules\\unrelated\\dist\\cli.js" %*\r\n');
    assert.equal(output(execute(["update", "--check"], { entry, response: version })).canSelfUpdate, false);
    await writeFile(shim, '@echo off\r\n"%_prog%" "%dp0%\\node_modules\\wallbit-cli\\dist\\cli.js" %*\r\n');
  } else {
    const bin = join(prefix, "bin");
    await mkdir(bin, { recursive: true });
    await symlink(entry, join(bin, "wallbit"));
  }
  const before = output(execute(["update", "--check"], { entry, response: version }));
  assert.equal(before.canSelfUpdate, true);
  assert.equal(before.status, "current");
  const release = await lockfile.lock(modules, { lockfilePath: join(modules, ".wallbit-cli-update.lock") });
  try {
    const blocked = output(execute(["update"], { entry, cache: join(root, "other-cache") }));
    assert.equal(blocked.error.code, "UPDATE_IN_PROGRESS");
  } finally {
    await release();
  }
  const result = execute([], { entry: join(installed, "dist", "update-worker.js"), response: version });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, "");
  const cache = join(root, "cache", "wallbit-cli");
  const [key] = await readdir(cache);
  const stamp = join(cache, key, "last-check");
  const timestamp = (await stat(stamp)).mtimeMs;
  execute([], { entry: join(installed, "dist", "update-worker.js") });
  assert.equal((await stat(stamp)).mtimeMs, timestamp);
});
