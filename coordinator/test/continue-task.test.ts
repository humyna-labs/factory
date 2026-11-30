// F22 (owner, 2026-11-30; resume-sg#88): continue an escalated task on its own branch. #88 escalated three times; its
// last branch held a nearly complete layout with one review major left, and a restart would have redone all of it
// from main (about 14 USD). --continue keeps the branch, merges the current main, and gives the builder fresh attempts
// with the last review's blocking findings; a merge conflict stops it for the owner.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { continueNote } from "../src/coordinator.ts";
import { exec } from "../src/exec.ts";
import type { Scenario } from "../src/runner/stub.ts";
import { dryRun, tmp } from "./helpers.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim();

/** A task that escalated after three review failures (each with a src/ major and a tests/ major). */
async function escalated(n: number) {
  const r = await dryRun((f) => {
    f.issues = [{ number: n, title: "Shell", labels: ["factory:ready", "risk:low"], body: "x" }];
    f.scenarios = {};
  });
  const issue = r.gh.issues.get(`humyna-labs/resume-sg#${n}`);
  if (!issue) throw new Error("fixture");
  issue.labels = ["factory:escalated", "risk:low"];
  issue.state = "open";
  const { loadFactoryConfig } = await import("../src/config.ts");
  const { EventLog, readEvents } = await import("../src/events.ts");
  const { RunsCsvWriter } = await import("../src/runs-csv.ts");
  const { StubRunner } = await import("../src/runner/stub.ts");
  const { StubGates } = await import("../src/gates/stub.ts");
  const { GitWorkspace } = await import("../src/workspace/git.ts");
  const co = await import("../src/coordinator.ts");
  const cfg = loadFactoryConfig(join(r.repoDir, ".factory", "factory.yaml"));
  const seen: { role: string; previousFailure: string }[] = [];
  const deps = (scenario: Scenario) => ({
    cfg,
    gh: r.gh,
    runner: new StubRunner({ [`resume-sg#${n}`]: scenario }, (s) => seen.push({ role: s.role, previousFailure: s.previousFailure ?? "" })),
    gates: new StubGates({}),
    workspace: new GitWorkspace(exec, { repoDir: r.repoDir, worktreesDir: r.paths.worktreesDir, baseBranch: "main", remote: "origin" }),
    exec,
    ledger: new RunsCsvWriter(r.paths.runsCsv),
    events: new EventLog(r.paths.events),
    paths: r.paths,
    now: () => new Date(),
  });
  const first = await co.runTask(deps({ reviewer: ["review-mixed", "review-mixed", "review-mixed"] }), await co.restartTask(deps({}), issue, "F22 setup"));
  expect(first.final).toBe("escalated");
  const branch = `factory/resume-sg-${n}-r2`;
  const events = () => readEvents(r.paths.events).filter((e) => e.task === `resume-sg#${n}`);
  const origin = git(r.repoDir, "remote", "get-url", "origin");
  /** Someone merges a commit to main on the remote. */
  const mainMoves = (file: string, text: string) => {
    const other = tmp("factory-f22-main-");
    execFileSync("git", ["clone", "-q", origin, other]);
    mkdirSync(join(other, file, ".."), { recursive: true });
    writeFileSync(join(other, file), text);
    git(other, "add", "-A");
    git(other, "commit", "-qm", "main moves on\n\nAgent-Role: coordinator");
    git(other, "push", "-q", "origin", "HEAD:main");
    return git(other, "rev-parse", "HEAD");
  };
  return { r, issue, co, deps, seen, branch, events, mainMoves };
}

describe("F22: continue an escalated task on its own branch", () => {
  it("merges the current main, starts at impl with attempt 1 and the last review's findings, and finishes", async () => {
    const t = await escalated(881);
    const before = git(t.r.repoDir, "rev-parse", t.branch);
    const mainTip = t.mainMoves("NOTES.md", "main moved\n");
    t.seen.length = 0;
    const d = t.deps({ builder: ["pass"], reviewer: ["pass"] });
    const cont = await t.co.continueTask(d, t.issue, "after the review's shadow finding");
    expect(cont.labels).toContain("factory:impl");
    // The F16 baseline of a continued task is the main it was merged with.
    expect(await d.workspace.baseSha(d.workspace.worktreeFor(t.issue))).toBe(git(t.r.repoDir, "rev-parse", "origin/main"));
    expect(git(t.r.repoDir, "rev-parse", "origin/main")).toBe(mainTip);
    expect(cont.labels).not.toContain("factory:escalated");
    const res = await t.co.runTask(d, cont);
    expect(res.final).not.toBe("escalated");
    // The earlier work and the new main are both in the branch; no history was rewritten.
    const log = git(t.r.repoDir, "log", "--format=%H %s", t.branch);
    expect(log).toContain(before);
    expect(log).toContain(mainTip);
    expect(log).toMatch(/Merge origin\/main into factory\/resume-sg-881-r2/);
    // Only the stages after the continue ran: impl (attempt 1), then the usual checks; no tests stage.
    const ev = t.events();
    const at = ev.map((e) => e.type).lastIndexOf("task-continue");
    const after = ev.slice(at).filter((e) => e.type === "stage").map((e) => `${String(e.stage)}:${String(e.attempt)}:${e.passed === true ? "pass" : "fail"}`);
    expect(after.slice(0, 4)).toEqual(["impl:1:pass", "verify:1:pass", "review:1:pass", "compliance:1:pass"]);
    expect(ev[at]?.findings).toContain("src/features/issue-881.ts:1 (major): wrong result");
    // The builder was told to continue, with the review's blocking findings; nobody else got the note.
    const builder = t.seen.filter((s) => s.role === "builder");
    expect(builder).toHaveLength(1);
    expect(builder[0]?.previousFailure).toContain("this task escalated and the owner continued it (after the review's shadow finding)");
    expect(builder[0]?.previousFailure).toContain("Blocker and major findings of the last review: tests/tmp_edit.py:1 (major)");
    expect(t.seen.filter((s) => s.role !== "builder").every((s) => !s.previousFailure.includes("Note from the coordinator"))).toBe(true);
  });

  it("a conflict with main stops it: nothing merged, still escalated, no worktree, the paths reported", async () => {
    const t = await escalated(882);
    const before = git(t.r.repoDir, "rev-parse", t.branch);
    t.mainMoves("src/features/issue-882.ts", "export const main = 1;\n");
    const d = t.deps({});
    await expect(t.co.continueTask(d, t.issue, "try")).rejects.toThrow(/merging main into factory\/resume-sg-882-r2 conflicts in src\/features\/issue-882\.ts; not continued/);
    expect(git(t.r.repoDir, "rev-parse", t.branch)).toBe(before);
    expect(t.r.gh.issues.get("humyna-labs/resume-sg#882")?.labels).toContain("factory:escalated");
    expect(git(t.r.repoDir, "worktree", "list")).not.toContain("resume-sg-882");
    const refused = t.events().filter((e) => e.type === "task-continue-refused");
    expect(refused).toHaveLength(1);
    expect(refused[0]?.conflicts).toBe("src/features/issue-882.ts");
    expect(t.events().some((e) => e.type === "task-continue")).toBe(false);
  });

  it("only an escalated, open task with a local branch can be continued", async () => {
    const t = await escalated(883);
    const d = t.deps({});
    await expect(t.co.continueTask(d, { ...t.issue, labels: ["factory:needs-human", "risk:low"] }, "x")).rejects.toThrow(/is not escalated/);
    await expect(t.co.continueTask(d, { ...t.issue, state: "closed" }, "x")).rejects.toThrow(/is closed/);
    const wt = d.workspace.worktreeFor(t.issue);
    git(t.r.repoDir, "worktree", "add", "-q", "--detach", wt, "main");
    await expect(t.co.continueTask(d, t.issue, "x")).rejects.toThrow(/the task worktree .* still exists/);
    git(t.r.repoDir, "worktree", "remove", "--force", wt);
    git(t.r.repoDir, "branch", "-m", t.branch, "elsewhere");
    await expect(t.co.continueTask(d, t.issue, "x")).rejects.toThrow(/no local branch factory\/resume-sg-883-r2/);
  });

  it("escalating again after a continue is recorded again: a new terminal row and comment", async () => {
    const t = await escalated(884);
    const d = t.deps({ reviewer: ["review-mixed", "review-mixed", "review-mixed"] });
    const res = await t.co.runTask(d, await t.co.continueTask(d, t.issue, "one more go"));
    expect(res.final).toBe("escalated");
    const ev = t.events();
    expect(ev.filter((e) => e.type === "terminal" && e.outcome === "escalated")).toHaveLength(2);
    expect(ev.filter((e) => e.type === "escalation-comment")).toHaveLength(2);
    const at = ev.map((e) => e.type).lastIndexOf("task-continue");
    expect(ev.slice(at).filter((e) => e.type === "stage" && e.stage === "impl").map((e) => e.attempt)).toEqual([1, 2, 3]);
  });

  it("the note without findings, and with them cut at 2000 characters", () => {
    expect(continueNote("factory/p-1-r3", "why", undefined)).toBe("Note from the coordinator: this task escalated and the owner continued it (why). Your earlier work is kept on the branch factory/p-1-r3, with the current main merged in. Continue from it; the builder attempts start again at 1.");
    const tail = continueNote("b", "r", `src/a.ts:1 (major): ${"x".repeat(3000)}`).split("\nBlocker and major findings of the last review: ")[1] ?? "";
    expect(tail.length).toBe(2000);
  });
});

describe("F22: the CLI", () => {
  it("--continue and --restart are exclusive, and --continue needs a reason", () => {
    const cli = readFileSync(join(import.meta.dirname, "..", "src", "cli.ts"), "utf8");
    expect(cli).toContain('give --restart or --continue, not both');
    expect(cli).toContain("--continue needs a reason");
  });
});
