import { statSync } from "node:fs";
import { copyFile, link, mkdir, mkdtemp, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Effect } from "effect";
import { CliError } from "./errors.js";
import { packageDirectory } from "./package-info.js";

const skillInstallCommand = "wallbit skill install";
const skillsSh = "https://skills.sh/cuevaio/wallbit-cli/wallbit";
const skillPath = join("wallbit", "SKILL.md");

function isFile(path: string) {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
  } catch {
    return false;
  }
}

export function skillInfo() {
  const home = homedir();
  const target = join(home, ".agents", "skills", skillPath);
  const candidates = [
    target,
    join(home, ".claude", "skills", skillPath),
    join(home, ".codex", "skills", skillPath),
    join(process.env.XDG_CONFIG_HOME || join(home, ".config"), "opencode", "skills", skillPath)
  ];
  for (let directory = process.cwd(); ; directory = dirname(directory)) {
    candidates.push(join(directory, ".agents", "skills", skillPath));
    candidates.push(join(directory, ".claude", "skills", skillPath));
    candidates.push(join(directory, ".opencode", "skills", skillPath));
    if (dirname(directory) === directory) break;
  }
  const installed = candidates.some(isFile);
  return { installed, target, installCommand: skillInstallCommand, url: skillsSh };
}

export const installSkill = Effect.tryPromise({
  try: async () => {
    const { target, url } = skillInfo();
    const directory = dirname(target);
    await mkdir(directory, { recursive: true });
    const temporary = await mkdtemp(join(directory, ".install-"));
    const file = join(temporary, "SKILL.md");
    try {
      await copyFile(join(packageDirectory, "skills", skillPath), file);
      try {
        // A hard link publishes the full file atomically without replacing an existing skill or symlink.
        await link(file, target);
        return { status: "installed", path: target, url };
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "EEXIST" && isFile(target)) {
          return { status: "already-installed", path: target, url };
        }
        throw error;
      }
    } finally {
      // Cleanup is best effort once the skill has been published.
      await rm(temporary, { force: true, recursive: true }).catch(() => {});
    }
  },
  catch: () => new CliError({
    code: "SKILL_INSTALL_FAILED",
    message: "Could not install the Wallbit skill in ~/.agents/skills. Check directory permissions or use Skills.sh.",
    details: { url: skillsSh }
  })
});
