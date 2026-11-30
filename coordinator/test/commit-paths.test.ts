// F23 (resume-sg#102, 2026-12-01): the builder deleted two svg files with `git rm` and named a valid Test-defect. The
// F19 partial commit ran `git add -- <changed src paths>`, git refused the removed paths ("pathspec did not match any
// files"), and the coordinator stopped mid-stage with the label on factory:impl. commitPaths now adds only the paths
// that are still in the worktree or the index; a removal already staged is taken by the path-limited commit.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { exec } from "../src/exec.ts";
import { GitWorkspace } from "../src/workspace/git.ts";
import { tmp } from "./helpers.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** A repo with two svgs and a page committed, plus a workspace pointed at it. */
function repo() {
  const dir = tmp("factory-f23-");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "commit.gpgsign", "false");
  mkdirSync(join(dir, "src", "assets"), { recursive: true });
  mkdirSync(join(dir, "src", "pages"), { recursive: true });
  writeFileSync(join(dir, "src", "assets", "a.svg"), "<svg/>\n");
  writeFileSync(join(dir, "src", "assets", "b.svg"), "<svg/>\n");
  writeFileSync(join(dir, "src", "pages", "How.tsx"), "export const v = 1;\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  const ws = new GitWorkspace(exec, { repoDir: dir, worktreesDir: tmp("factory-f23-wt-"), baseBranch: "main", remote: "origin" });
  return { dir, ws };
}
const lastCommit = (dir: string) => git(dir, "show", "--name-status", "--format=%s", "HEAD").split("\n").filter(Boolean);

describe("F23: commitPaths with removed files", () => {
  it("a removal staged by `git rm` is committed with the other changes (the #102 case)", async () => {
    const { dir, ws } = repo();
    git(dir, "rm", "-q", "src/assets/a.svg", "src/assets/b.svg");
    writeFileSync(join(dir, "src", "pages", "How.tsx"), "export const v = 2;\n");
    const paths = ["src/assets/a.svg", "src/assets/b.svg", "src/pages/How.tsx"];
    expect(await ws.commitPaths(dir, paths, "factory(impl): partial p#102 attempt 1", "builder")).toBe(true);
    expect(lastCommit(dir)).toEqual(["factory(impl): partial p#102 attempt 1", "D\tsrc/assets/a.svg", "D\tsrc/assets/b.svg", "M\tsrc/pages/How.tsx"]);
    expect(git(dir, "status", "--porcelain")).toBe("");
  });

  it("a file removed from the worktree only (plain rm) is committed as a removal, and a new file is added", async () => {
    const { dir, ws } = repo();
    rmSync(join(dir, "src", "assets", "a.svg"));
    writeFileSync(join(dir, "src", "pages", "New.tsx"), "export const n = 1;\n");
    expect(await ws.commitPaths(dir, ["src/assets/a.svg", "src/pages/New.tsx"], "partial", "builder")).toBe(true);
    expect(lastCommit(dir)).toEqual(["partial", "D\tsrc/assets/a.svg", "A\tsrc/pages/New.tsx"]);
  });

  it("a plain rm as the only change is still committed", async () => {
    const { dir, ws } = repo();
    rmSync(join(dir, "src", "assets", "b.svg"));
    expect(await ws.commitPaths(dir, ["src/assets/b.svg"], "plain rm", "builder")).toBe(true);
    expect(lastCommit(dir)).toEqual(["plain rm", "D\tsrc/assets/b.svg"]);
  });

  it("only removals: still a commit; nothing changed: false and no commit", async () => {
    const { dir, ws } = repo();
    git(dir, "rm", "-q", "src/assets/b.svg");
    expect(await ws.commitPaths(dir, ["src/assets/b.svg"], "only removal", "builder")).toBe(true);
    expect(lastCommit(dir)).toEqual(["only removal", "D\tsrc/assets/b.svg"]);
    const head = git(dir, "rev-parse", "HEAD");
    expect(await ws.commitPaths(dir, ["src/pages/How.tsx"], "nothing", "builder")).toBe(false);
    expect(git(dir, "rev-parse", "HEAD")).toBe(head);
  });

  it("other changes in the worktree stay out of the commit", async () => {
    const { dir, ws } = repo();
    git(dir, "rm", "-q", "src/assets/a.svg");
    writeFileSync(join(dir, "src", "pages", "How.tsx"), "export const v = 3;\n");
    expect(await ws.commitPaths(dir, ["src/assets/a.svg"], "just the svg", "builder")).toBe(true);
    expect(lastCommit(dir)).toEqual(["just the svg", "D\tsrc/assets/a.svg"]);
    expect(git(dir, "status", "--porcelain")).toBe("M src/pages/How.tsx");
  });
});
