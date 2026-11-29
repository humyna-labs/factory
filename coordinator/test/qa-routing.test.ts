// F18 (owner, 2026-11-29; resume-sg#84): review findings that only QA can fix go to QA, and QA may leave only test
// files under tests/. Before the fix a failed review always went to the builder, which may not write tests/, so
// #84's restart escalated after two builder attempts that could change nothing.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readEvents } from "../src/events.ts";
import { findingPaths, isTestFile, nonTestFiles, testOnlyFindings } from "../src/qa-routing.ts";
import { MAX_TEST_REWRITES, transition } from "../src/state.ts";
import { dryRun, tmp } from "./helpers.ts";

const table = (...rows: string[]) => ["## 2. Findings", "| file:line | severity | finding | suggested fix |", "|---|---|---|---|", ...rows, "", "## 5. Surprises", "none"].join("\n");

describe("F18: testOnlyFindings reads the blocker and major findings of a review report", () => {
  it("#84's review: two majors under tests/ and minors under src/ go to QA, with both majors in the text", () => {
    const out = testOnlyFindings(
      table(
        "| tests/tmp_edit.py:1 | major | A 68-line Python scratch script was committed. | Delete it. |",
        "| tests/unit/security-r2-hardening.test.ts:192 | major | No test puts a key in a row. | Add the test. |",
        "| src/examples/index.ts:21 | minor | An old session keeps the old marker. | Optional. |",
        "| src/privacy/sessionStore.ts:146 | minor | The text stays on screen. | None. |",
      ),
    );
    expect(out).toContain("tests/tmp_edit.py:1 (major): A 68-line Python scratch script was committed.");
    expect(out).toContain("tests/unit/security-r2-hardening.test.ts:192 (major)");
    expect(out).not.toContain("src/");
  });
  it("a major outside tests/ keeps the builder route", () => {
    expect(testOnlyFindings(table("| tests/unit/a.test.ts:1 | major | x | y |", "| src/a.ts:2 | major | x | y |"))).toBeUndefined();
  });
  it("a blocker counts like a major", () => {
    expect(testOnlyFindings(table("| tests/unit/a.test.ts:1 | blocker | x | y |"))).toContain("(blocker)");
    expect(testOnlyFindings(table("| tests/unit/a.test.ts:1 | major | x | y |", "| src/a.ts:2 | blocker | x | y |"))).toBeUndefined();
  });
  it("a cell that names a tests/ path and a src/ path keeps the builder route", () => {
    expect(testOnlyFindings(table("| tests/unit/a.test.ts:3 (code: src/ai/mask.ts:232) | major | x | y |"))).toBeUndefined();
    expect(testOnlyFindings(table("| tests/unit/a.test.ts:3, tests/e2e/b.spec.ts:9 | major | x | y |"))).toContain("tests/unit/a.test.ts:3");
  });
  it("a finding with no readable path, or a path that climbs out of tests/, keeps the builder route", () => {
    expect(testOnlyFindings(table("| general | major | x | y |"))).toBeUndefined();
    expect(testOnlyFindings(table("| tests/../src/a.ts:1 | major | x | y |"))).toBeUndefined();
    expect(testOnlyFindings(table("| testsx/a.ts:1 | major | x | y |"))).toBeUndefined();
  });
  it("only minors, or no table at all: nothing for QA (the review did not fail on findings)", () => {
    expect(testOnlyFindings(table("| tests/unit/a.test.ts:1 | minor | x | y |"))).toBeUndefined();
    expect(testOnlyFindings("FAIL\nno table")).toBeUndefined();
  });
  it("a blocking severity in another column means the table did not parse: keep the builder route", () => {
    expect(testOnlyFindings(table("| tests/unit/a.test.ts:1 | major | x | y |", "| a | b | major | c |"))).toBeUndefined();
  });
  it("backticks and a severity with a note still parse", () => {
    expect(testOnlyFindings(table("| `tests/unit/a.test.ts:4` | major (spec risk) | x | y |"))).toContain("tests/unit/a.test.ts:4");
  });
  it("findingPaths drops line numbers and finds every path of a cell", () => {
    expect(findingPaths("src/ai/mask.ts:232 (used at src/ai/tailor.ts:332-340, a.ts)")).toEqual(["src/ai/mask.ts", "src/ai/tailor.ts", "a.ts"]);
  });
});

describe("F18: only test files under tests/", () => {
  it.each(["tests/unit/a.test.ts", "tests/unit/b.test.tsx", "tests/fixtures/c.json", "tests/e2e/flow-helpers.ts"])("%s is allowed", (p) => {
    expect(isTestFile(p)).toBe(true);
  });
  it.each(["tests/tmp_edit.py", "tests/run.sh", "tests/notes.md", "tests/unit/tmp_check.test.ts", "tests/scratch.ts", "tests/unit/Scratch-notes.ts", "tests/unit/TMP_x.json"])("%s is refused", (p) => {
    expect(isTestFile(p)).toBe(false);
  });
  it("nonTestFiles lists changed files that exist, under tests/ only; a deleted script is fine", () => {
    const wt = tmp("factory-f18-");
    for (const p of ["tests/tmp_edit.py", "tests/unit/a.test.ts", "src/tmp_x.py"]) {
      mkdirSync(join(wt, p, ".."), { recursive: true });
      writeFileSync(join(wt, p), "x\n");
    }
    expect(nonTestFiles(wt, ["tests/tmp_edit.py", "tests/unit/a.test.ts", "src/tmp_x.py", "tests/old.sh"])).toEqual(["tests/tmp_edit.py"]);
  });
});

describe("F18: transitions", () => {
  const ctx = (o: { implAttempts?: number; testRewrites?: number; testFindingsOnly?: boolean; badTestFiles?: boolean }) => ({ implAttempts: o.implAttempts ?? 1, maxImplAttempts: 3, risk: "low" as const, testRewrites: o.testRewrites ?? 0, ...o });
  it("a failed review with tests-only findings goes to tests while QA rewrites remain", () => {
    expect(MAX_TEST_REWRITES).toBe(2);
    expect(transition("review", false, ctx({ testFindingsOnly: true, testRewrites: 0 }))).toBe("tests");
    expect(transition("review", false, ctx({ testFindingsOnly: true, testRewrites: 1 }))).toBe("tests");
  });
  it("with the rewrites used up, the usual review rule applies", () => {
    expect(transition("review", false, ctx({ testFindingsOnly: true, testRewrites: 2, implAttempts: 1 }))).toBe("impl");
    expect(transition("review", false, ctx({ testFindingsOnly: true, testRewrites: 2, implAttempts: 3 }))).toBe("escalated");
  });
  it("a failed review without the flag goes to the builder as before", () => {
    expect(transition("review", false, ctx({}))).toBe("impl");
  });
  it("a tests stage with non-test files reruns QA while rewrites remain, then escalates", () => {
    expect(transition("tests", false, ctx({ badTestFiles: true, testRewrites: 0 }))).toBe("tests");
    expect(transition("tests", false, ctx({ badTestFiles: true, testRewrites: 1 }))).toBe("tests");
    expect(transition("tests", false, ctx({ badTestFiles: true, testRewrites: 2 }))).toBe("escalated");
  });
  it("any other tests failure still escalates at once; the flags do nothing on other stages", () => {
    expect(transition("tests", false, ctx({}))).toBe("escalated");
    expect(transition("impl", false, ctx({ testFindingsOnly: true, badTestFiles: true }))).toBe("impl");
    expect(transition("verify", false, ctx({ testFindingsOnly: true }))).toBe("impl");
  });
});

const stages = (r: Awaited<ReturnType<typeof dryRun>>, n: number) =>
  readEvents(r.paths.events).filter((e) => e.task === `resume-sg#${n}` && e.type === "stage");
const seq = (ev: ReturnType<typeof stages>) => ev.map((e) => `${String(e.stage)}:${e.passed === true ? "pass" : "fail"}`);
const branchFiles = (repoDir: string, branch: string) => execFileSync("git", ["ls-tree", "-r", "--name-only", branch], { cwd: repoDir, encoding: "utf8" }).split("\n").filter(Boolean);

describe("F18 flows (stub roles, fake GitHub, local git)", () => {
  it("a review that fails on tests/ findings goes to QA, then the task finishes", async () => {
    const r = await dryRun((f) => {
      f.issues = [{ number: 231, title: "Shell", labels: ["factory:ready", "risk:low"], body: "x" }];
      f.scenarios = { "resume-sg#231": { reviewer: ["review-tests-only", "pass"] } };
    });
    expect(r.digest.done.map((d) => d.task)).toEqual(["resume-sg#231"]);
    const ev = stages(r, 231);
    expect(seq(ev).slice(0, 8)).toEqual(["tests:pass", "impl:pass", "verify:pass", "review:fail", "tests:pass", "impl:pass", "verify:pass", "review:pass"]);
    expect(String(ev.find((e) => e.stage === "review" && e.passed === false)?.test_findings)).toContain("tests/unit/issue-231.test.ts:3");
  });
  it("a review that fails with a src/ major still goes to the builder", async () => {
    const r = await dryRun((f) => {
      f.issues = [{ number: 232, title: "Shell", labels: ["factory:ready", "risk:low"], body: "x" }];
      f.scenarios = { "resume-sg#232": { reviewer: ["review-mixed", "pass"] } };
    });
    const ev = stages(r, 232);
    expect(seq(ev).slice(0, 5)).toEqual(["tests:pass", "impl:pass", "verify:pass", "review:fail", "impl:pass"]);
    expect(ev.some((e) => e.test_findings !== undefined)).toBe(false);
  });
  it("QA's scratch script fails the tests stage, QA reruns, and the script never reaches the branch", async () => {
    const r = await dryRun((f) => {
      f.issues = [{ number: 233, title: "Shell", labels: ["factory:ready", "risk:low"], body: "x" }];
      f.scenarios = { "resume-sg#233": { qa: ["scratch-file", "pass"] } };
    });
    expect(r.digest.done.map((d) => d.task)).toEqual(["resume-sg#233"]);
    const ev = stages(r, 233);
    expect(seq(ev).slice(0, 3)).toEqual(["tests:fail", "tests:pass", "impl:pass"]);
    expect(ev[0]?.bad_test_files).toBe("tests/tmp_edit.py");
    expect(String(ev[0]?.reason)).toMatch(/non-test files under tests\/ .*: tests\/tmp_edit\.py/);
    const files = branchFiles(r.repoDir, "factory/resume-sg-233");
    expect(files).toContain("tests/unit/issue-233.test.ts");
    expect(files).not.toContain("tests/tmp_edit.py");
  });
  it("QA leaving a scratch script three times escalates after two rewrites", async () => {
    const r = await dryRun((f) => {
      f.issues = [{ number: 234, title: "Shell", labels: ["factory:ready", "risk:low"], body: "x" }];
      f.scenarios = { "resume-sg#234": { qa: ["scratch-file", "scratch-file", "scratch-file"] } };
    });
    expect(seq(stages(r, 234))).toEqual(["tests:fail", "tests:fail", "tests:fail"]);
    expect(r.gh.issues.get("humyna-labs/resume-sg#234")?.labels).toContain("factory:escalated");
  });
  it("tests-only review findings use the same rewrite limit: no third QA rewrite; the usual rule then escalates (3 builder runs)", async () => {
    const r = await dryRun((f) => {
      f.issues = [{ number: 235, title: "Shell", labels: ["factory:ready", "risk:low"], body: "x" }];
      f.scenarios = { "resume-sg#235": { reviewer: ["review-tests-only", "review-tests-only", "review-tests-only", "pass"] } };
    });
    const s = seq(stages(r, 235));
    expect(s.filter((x) => x === "tests:pass")).toHaveLength(3);
    expect(s).toEqual([
      "tests:pass", "impl:pass", "verify:pass", "review:fail",
      "tests:pass", "impl:pass", "verify:pass", "review:fail",
      "tests:pass", "impl:pass", "verify:pass", "review:fail",
    ]);
    expect(r.gh.issues.get("humyna-labs/resume-sg#235")?.labels).toContain("factory:escalated");
  });
});

describe("F18: QA's rerun sees the findings", () => {
  it("the QA session after a tests-only review failure gets the findings as its previous failure", async () => {
    const r = await dryRun((f) => {
      f.issues = [{ number: 236, title: "Shell", labels: ["factory:ready", "risk:low"], body: "x" }];
      f.scenarios = {};
    });
    const issue = r.gh.issues.get("humyna-labs/resume-sg#236");
    if (!issue) throw new Error("fixture");
    issue.labels = ["factory:escalated", "risk:low"];
    issue.state = "open";
    const { loadFactoryConfig } = await import("../src/config.ts");
    const { EventLog } = await import("../src/events.ts");
    const { RunsCsvWriter } = await import("../src/runs-csv.ts");
    const { StubRunner } = await import("../src/runner/stub.ts");
    const { StubGates } = await import("../src/gates/stub.ts");
    const { GitWorkspace } = await import("../src/workspace/git.ts");
    const { exec } = await import("../src/exec.ts");
    const { restartTask, runTask } = await import("../src/coordinator.ts");
    const seen: { role: string; previousFailure?: string }[] = [];
    const runner = new StubRunner({ "resume-sg#236": { reviewer: ["review-tests-only", "pass"] } }, (s) => seen.push({ role: s.role, ...(s.previousFailure ? { previousFailure: s.previousFailure } : {}) }));
    const cfg = loadFactoryConfig(join(r.repoDir, ".factory", "factory.yaml"));
    const d = { cfg, gh: r.gh, runner, gates: new StubGates({}), workspace: new GitWorkspace(exec, { repoDir: r.repoDir, worktreesDir: r.paths.worktreesDir, baseBranch: "main", remote: "origin" }), exec, ledger: new RunsCsvWriter(r.paths.runsCsv), events: new EventLog(r.paths.events), paths: r.paths, now: () => new Date() };
    await runTask(d, await restartTask(d, issue, "F18 test"));
    const qaRuns = seen.filter((s) => s.role === "qa");
    expect(qaRuns).toHaveLength(2);
    expect(qaRuns[1]?.previousFailure).toMatch(/^review: findings under tests\/ for QA to fix: tests\/tmp_edit\.py:1 \(major\)/);
    expect(qaRuns[1]?.previousFailure).not.toContain("src/");
  });
});
