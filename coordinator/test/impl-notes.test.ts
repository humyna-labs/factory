// F19 (owner, 2026-11-29; resume-sg#87): after a failed builder attempt the next one is told what happened to its
// changes, with the last review's blocking findings; a failure whose only cause is a valid Test-defect keeps the
// attempt's src/ changes as a "factory(impl): partial" commit. In #87, attempt 2 fixed a CSS rule and named a test
// defect; the worktree was reset silently, attempt 3 believed the fix was there, and the task escalated.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { implNote } from "../src/coordinator.ts";
import { exec } from "../src/exec.ts";
import { blockingFindings } from "../src/qa-routing.ts";
import type { GateRunner } from "../src/gates/types.ts";
import type { Scenario } from "../src/runner/stub.ts";
import { dryRun } from "./helpers.ts";

const table = (...rows: string[]) => ["## 2. Findings", "| file:line | severity | finding | suggested fix |", "|---|---|---|---|", ...rows, "", "## 5. Surprises", "none"].join("\n");
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });

describe("F19: the note for the next builder session", () => {
  it("after a plain failure: all changes discarded, redo them", () => {
    const n = implNote(2, undefined, undefined);
    expect(n).toBe("Note from the coordinator: builder attempt 2 failed, and all its changes were discarded (the worktree was reset to the last commit). Redo every change you still need.");
  });
  it("after a kept partial: the files and the instruction to continue", () => {
    const n = implNote(2, "src/styles/app.css", undefined);
    expect(n).toContain("builder attempt 2 ended with a valid Test-defect");
    expect(n).toContain('kept as the commit "factory(impl): partial" (src/styles/app.css)');
    expect(n).toContain("Continue from that commit.");
    expect(n).not.toContain("Redo every change");
  });
  it("the last review's blocking findings follow, at most 2000 characters", () => {
    const n = implNote(3, undefined, `src/a.ts:1 (major): ${"x".repeat(3000)}`);
    const tail = n.split("\nBlocker and major findings of the last review: ")[1] ?? "";
    expect(tail.startsWith("src/a.ts:1 (major): ")).toBe(true);
    expect(tail.length).toBe(2000);
  });
});

describe("F19: blockingFindings", () => {
  it("lists every blocker and major finding, whatever the path, and no minor", () => {
    const out = blockingFindings(table("| src/styles/app.css:2115 | major | the 44px rule targets .rhead | use real classes |", "| tests/e2e/ui-dialogs.spec.ts:6 | major | two screenshots missing | add them |", "| src/i18n/zh.ts:1 | minor | wording | optional |"));
    expect(out).toBe("src/styles/app.css:2115 (major): the 44px rule targets .rhead | tests/e2e/ui-dialogs.spec.ts:6 (major): two screenshots missing");
  });
  it("nothing blocking, or a table that does not parse: undefined", () => {
    expect(blockingFindings(table("| src/a.ts:1 | minor | x | y |"))).toBeUndefined();
    expect(blockingFindings(table("| a | b | major | c |"))).toBeUndefined();
  });
  it("is cut at 2000 characters", () => {
    const rows = Array.from({ length: 60 }, (_, i) => `| src/f${i}.ts:1 | major | ${"y".repeat(60)} | z |`);
    expect(blockingFindings(table(...rows))?.length).toBe(2000);
  });
});

/** Runs one task with stub roles, recording what each session was told; gates default to the stub gates. */
async function runWith(n: number, scenario: Scenario, gates?: GateRunner) {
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
  const { restartTask, runTask } = await import("../src/coordinator.ts");
  const seen: { role: string; attempt: number; previousFailure: string }[] = [];
  const runner = new StubRunner({ [`resume-sg#${n}`]: scenario }, (s) => seen.push({ role: s.role, attempt: s.attempt, previousFailure: s.previousFailure ?? "" }));
  const cfg = loadFactoryConfig(join(r.repoDir, ".factory", "factory.yaml"));
  const d = { cfg, gh: r.gh, runner, gates: gates ?? new StubGates({}), workspace: new GitWorkspace(exec, { repoDir: r.repoDir, worktreesDir: r.paths.worktreesDir, baseBranch: "main", remote: "origin" }), exec, ledger: new RunsCsvWriter(r.paths.runsCsv), events: new EventLog(r.paths.events), paths: r.paths, now: () => new Date() };
  const res = await runTask(d, await restartTask(d, issue, "F19 test"));
  const all = readEvents(r.paths.events).filter((e) => e.task === `resume-sg#${n}`);
  const since = all.map((e) => e.type).lastIndexOf("task-restart");
  const stages = all.slice(since).filter((e) => e.type === "stage");
  const branch = `factory/resume-sg-${n}-r2`;
  return { r, res, seen, stages, seq: stages.map((e) => `${String(e.stage)}:${e.passed === true ? "pass" : "fail"}`), branch };
}

describe("F19 replay of resume-sg#87", () => {
  it("attempt 2's src fix survives its Test-defect, and attempt 3 is told it was kept, with review 1's majors", async () => {
    // #87: attempt 1 passed; review 1 failed on a src/ major and a tests/ major (builder route); attempt 2 fixed the
    // CSS and named a test defect; QA rewrote; attempt 3 changed nothing.
    const { r, res, seen, stages, seq, branch } = await runWith(871, { builder: ["pass", "defect-with-fix", "pass-nochange"], reviewer: ["review-mixed", "pass"] });
    expect(seq.slice(0, 9)).toEqual(["tests:pass", "impl:pass", "verify:pass", "review:fail", "impl:fail", "tests:pass", "impl:pass", "verify:pass", "review:pass"]);
    expect(res.final).not.toBe("escalated");
    // The fix is on the branch, through the partial commit of attempt 2.
    expect(git(r.repoDir, "ls-tree", "-r", "--name-only", branch).split("\n")).toContain("src/styles/fix.css");
    expect(git(r.repoDir, "log", "--format=%s", branch)).toContain("factory(impl): partial resume-sg#871 attempt 2");
    expect(stages.find((e) => e.stage === "impl" && e.passed === false)?.partial_kept).toBe("src/features/issue-871.ts, src/styles/fix.css");
    // Attempt 3 knows what happened, and what review 1 asked for.
    const third = seen.filter((s) => s.role === "builder")[2]?.previousFailure ?? "";
    expect(third).toContain("builder attempt 2 ended with a valid Test-defect");
    expect(third).toContain("(src/features/issue-871.ts, src/styles/fix.css)");
    expect(third).toContain("Blocker and major findings of the last review: tests/tmp_edit.py:1 (major)");
    expect(third).toContain("src/features/issue-871.ts:1 (major): wrong result");
    // QA in between gets the test defect, not the builder note.
    expect(seen.filter((s) => s.role === "qa")[1]?.previousFailure).toMatch(/^impl: Test-defect: tests\/unit\/issue-871\.test\.ts:1/);
    expect(seen.filter((s) => s.role === "qa")[1]?.previousFailure).not.toContain("Note from the coordinator");
  });

  it("a plain builder failure: nothing is kept, and the next attempt is told all changes were discarded", async () => {
    const { r, seen, seq, branch } = await runWith(872, { builder: ["fail", "pass"] });
    expect(seq.slice(0, 3)).toEqual(["tests:pass", "impl:fail", "impl:pass"]);
    expect(git(r.repoDir, "log", "--format=%s", branch)).not.toContain("partial");
    expect(seen.filter((s) => s.role === "builder")[1]?.previousFailure).toContain("builder attempt 1 failed, and all its changes were discarded");
  });

  it("a Test-defect with an out-of-scope write keeps nothing", async () => {
    const { r, seen, branch } = await runWith(873, { builder: ["defect-out-of-scope", "pass"] });
    expect(git(r.repoDir, "log", "--format=%s", branch)).not.toContain("partial");
    expect(seen.filter((s) => s.role === "builder")[1]?.previousFailure).toContain("all its changes were discarded");
  });

  it("the note is for the builder only, and is gone once a builder attempt passes", async () => {
    const { seen } = await runWith(874, { builder: ["fail", "pass", "pass"], reviewer: ["pass", "review-mixed", "pass"] });
    const builders = seen.filter((s) => s.role === "builder");
    expect(builders[1]?.previousFailure).toContain("Note from the coordinator");
    // attempt 3 follows a failed review, not a failed builder attempt: no builder note
    expect(builders[2]?.previousFailure).not.toContain("Note from the coordinator");
    expect(seen.filter((s) => s.role !== "builder").every((s) => !s.previousFailure.includes("Note from the coordinator"))).toBe(true);
  });
});

describe("F19 and F01a: a kept partial leaves the worktree clean for the gates", () => {
  it("with the real shell gates, verify after a partial commit sees no change and does not escalate", async () => {
    const { parseFactoryConfig } = await import("../src/config.ts");
    const { ShellGates } = await import("../src/gates/shell.ts");
    const shell = new ShellGates(
      parseFactoryConfig("version: 1\nproduct: p\nrepo: humyna-labs/p\nhigh_risk_paths: [package.json]\ngates: { typecheck: 'true', lint: 'true', unit: 'true', e2e: 'true' }\nred_gate: unit\ndeploy: { provider: cloudflare-pages, mode: git-integration }\n"),
      exec,
    );
    const dirty: string[] = [];
    const gates: GateRunner = {
      name: "shell",
      red: async () => ({ name: "red", ok: true, detail: "fails as expected" }),
      verify: async (ctx) => {
        dirty.push(git(ctx.worktree, "status", "--porcelain"));
        return shell.verify(ctx);
      },
    };
    const { res, seq, stages } = await runWith(875, { builder: ["defect-with-fix", "pass"] }, gates);
    expect(seq.slice(0, 5)).toEqual(["tests:pass", "impl:fail", "tests:pass", "impl:pass", "verify:pass"]);
    expect(stages.find((e) => e.stage === "impl" && e.passed === false)?.partial_kept).toBe("src/features/issue-875.ts, src/styles/fix.css");
    expect(dirty).toEqual([""]);
    expect(stages.some((e) => e.escalate === true)).toBe(false);
    expect(res.final).not.toBe("escalated");
  });
});
