// F20 (resume-sg#88, 2026-11-30): exec decoded every stdout chunk on its own, so a multi-byte UTF-8 character split
// across two pipe chunks became two U+FFFD characters. The fail-first check reads the test diff through exec; an
// 87 KB diff with Chinese text then no longer applied to the baseline, and #88 escalated.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseFactoryConfig } from "../src/config.ts";
import { exec } from "../src/exec.ts";
import { ShellGates } from "../src/gates/shell.ts";
import { tmp } from "./helpers.ts";

// "页" is E9 A1 B5. The child writes the first byte, waits, then writes the rest, so the parent gets two chunks.
const SPLIT = (fd: 1 | 2) =>
  `const w = (b) => process.${fd === 1 ? "stdout" : "stderr"}.write(Buffer.from(b));` +
  "w([0x31, 0x20, 0xe9]); setTimeout(() => w([0xa1, 0xb5, 0x0a, 0x32, 0x20, 0xe9, 0xa1]), 150); setTimeout(() => w([0xb5]), 300);";

describe("F20: exec keeps multi-byte characters whole across chunks", () => {
  it("stdout: a character split over two chunks is decoded once", async () => {
    const r = await exec(process.execPath, ["-e", SPLIT(1)]);
    expect(r.stdout).toBe("1 页\n2 页");
    expect(r.stdout).not.toContain("�");
  });
  it("onStdoutLine gets whole lines, the last one without a newline too", async () => {
    const lines: string[] = [];
    await exec(process.execPath, ["-e", SPLIT(1)], { onStdoutLine: (l) => lines.push(l) });
    expect(lines).toEqual(["1 页", "2 页"]);
  });
  it("stderr: the same", async () => {
    const r = await exec(process.execPath, ["-e", SPLIT(2)]);
    expect(r.stderr).toBe("1 页\n2 页");
  });
  it("a large output with CJK text comes back byte for byte", async () => {
    const text = "核对结果 页 · A4 ".repeat(20000);
    const r = await exec(process.execPath, ["-e", "process.stdout.write(\"核对结果 页 · A4 \".repeat(20000))"]);
    expect(r.stdout.length).toBe(text.length);
    expect(r.stdout === text).toBe(true);
  });
});

describe("F20: the fail-first check applies a large test diff with Chinese text", () => {
  it("a 200 KB test change full of Chinese lines applies to the baseline and the check runs", async () => {
    const root = tmp("factory-f20-");
    const origin = join(root, "origin.git");
    const wt = join(root, "wt");
    const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { cwd, encoding: "utf8" }).trim();
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
    execFileSync("git", ["clone", "-q", origin, wt]);
    mkdirSync(join(wt, "tests"), { recursive: true });
    writeFileSync(join(wt, "src.txt"), "old\n");
    writeFileSync(join(wt, "tests", "zh.txt"), Array.from({ length: 4000 }, (_, i) => `第 ${i} 行：核对结果，页 · A4`).join("\n") + "\n");
    git(wt, "add", "-A");
    git(wt, "commit", "-qm", "base");
    git(wt, "push", "-q", "origin", "HEAD:main");
    git(wt, "fetch", "-q", "origin");
    const base = git(wt, "rev-parse", "HEAD");
    writeFileSync(join(wt, "tests", "zh.txt"), Array.from({ length: 4000 }, (_, i) => `第 ${i} 行：未放入，改动 · 匹配`).join("\n") + "\n");
    writeFileSync(join(wt, "tests", "check.sh"), 'if [ "$(cat src.txt)" = new ]; then echo " Tests  1 passed (1)"; else echo " Tests  1 failed (1)"; exit 1; fi\n');
    git(wt, "add", "-A");
    git(wt, "commit", "-qm", "factory(tests): attempt 1");
    expect(Buffer.byteLength(git(wt, "diff", "--binary", base, "HEAD", "--", "tests"))).toBeGreaterThan(150_000);
    const cfg = parseFactoryConfig("version: 1\nproduct: p\nrepo: humyna-labs/p\nhigh_risk_paths: [package.json]\ngates: { typecheck: 'true', lint: 'true', unit: 'sh tests/check.sh', e2e: 'true' }\nred_gate: unit\ndeploy: { provider: cloudflare-pages, mode: git-integration }\n");
    const r = await new ShellGates(cfg, exec, { install: "true", tmpRoot: tmp("factory-f20-red-") }).red({ worktree: wt, task: "p#1", attempt: 2, base });
    expect(r, r.detail).toMatchObject({ ok: true, detail: "unit fails as expected" });
  });
});

describe("F20: an incomplete last character is flushed at close, not lost", () => {
  // The child ends its output in the middle of "页" (only E9 A1): the decoder's end() gives one U+FFFD.
  const CUT = (fd: 1 | 2) => `process.${fd === 1 ? "stdout" : "stderr"}.write(Buffer.from([0x61, 0x0a, 0x62, 0xe9, 0xa1]))`;
  it("stdout and the last line", async () => {
    const lines: string[] = [];
    const r = await exec(process.execPath, ["-e", CUT(1)], { onStdoutLine: (l) => lines.push(l) });
    expect(r.stdout).toBe("a\nb�");
    expect(lines).toEqual(["a", "b�"]);
  });
  it("stderr", async () => {
    const r = await exec(process.execPath, ["-e", CUT(2)]);
    expect(r.stderr).toBe("a\nb�");
  });
});
