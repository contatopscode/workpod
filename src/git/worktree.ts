import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type WorktreeInfo = {
  root: string;
  gitCommonDir: string;
  gitDir: string;
  branch: string | null;
  head: string;
  detached: boolean;
};

async function git(cwd: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: 5000,
      maxBuffer: 1024 * 1024,
    });
    return stdout.trim();
  } catch (cause) {
    const error = cause as NodeJS.ErrnoException & { stderr?: string };
    if (error.code === "ENOENT")
      throw new Error("Git não foi encontrado no PATH.", { cause });
    if (error.code === "ETIMEDOUT")
      throw new Error("Git excedeu o tempo limite ao detectar o worktree.", {
        cause,
      });
    throw new Error(
      error.stderr?.trim() ||
        "O diretório atual não pertence a um repositório Git.",
      { cause },
    );
  }
}

async function resolveGitPath(cwd: string, value: string): Promise<string> {
  return realpath(value.startsWith("/") ? value : `${cwd}/${value}`);
}

export async function detectWorktree(
  cwd = process.cwd(),
): Promise<WorktreeInfo> {
  const root = await realpath(await git(cwd, ["rev-parse", "--show-toplevel"]));
  const gitDir = await resolveGitPath(
    root,
    await git(root, ["rev-parse", "--absolute-git-dir"]),
  );
  const gitCommonDir = await resolveGitPath(
    root,
    await git(root, ["rev-parse", "--git-common-dir"]),
  );
  const head = await git(root, ["rev-parse", "--verify", "HEAD"]);
  let branch: string | null;
  try {
    branch = await git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  } catch {
    branch = null;
  }
  return {
    root,
    gitCommonDir,
    gitDir,
    branch,
    head,
    detached: branch === null,
  };
}
