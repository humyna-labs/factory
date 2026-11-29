// F18 (owner, 2026-11-29; resume-sg#84): work that only QA can do goes back to QA.
// 1. A failed review whose blocker and major findings all name only tests/ paths goes to the tests stage, not to the
//    builder (the builder may not write tests/). Minor findings never decide the route. Any doubt (a finding with no
//    readable path, a path outside tests/, a table that does not parse) keeps today's route to the builder.
// 2. QA may commit only tests, fixtures and test helpers under tests/: .ts, .tsx or .json files whose name does not
//    start with tmp_ or scratch. Anything else fails the tests stage, which then reruns QA (one of its rewrites).
import { existsSync } from "node:fs";
import { basename, join } from "node:path";

const SEVERITY = /^(blocker|major|minor|nit)\b/i;
const BLOCKING = new Set(["blocker", "major"]);
/** A path with a slash (src/a.ts, tests/unit/x.test.ts) or a bare file name with an extension (a.ts). */
const PATH = /(?:^|[\s,;(])((?:[A-Za-z0-9_.@-]+\/)+[A-Za-z0-9_.@-]+|[A-Za-z0-9_@-]+\.[A-Za-z][A-Za-z0-9]*)(?::[0-9]+(?:-[0-9]+)?)?/g;

/** The file paths named in a finding's file:line cell, without line numbers. */
export function findingPaths(cell: string): string[] {
  return [...` ${cell.replace(/`/g, "")}`.matchAll(PATH)].map((m) => m[1] ?? "").filter(Boolean);
}

const underTests = (p: string): boolean => p.startsWith("tests/") && !p.split("/").includes("..");

/**
 * The blocker and major findings of a review report (rows `| file:line | severity | finding | fix |`), joined for the
 * QA prompt, when every one of them names only paths under tests/. undefined when there is none, or when any of them
 * names no path or a path outside tests/, or when a severity sits in an unexpected column.
 */
export function testOnlyFindings(report: string): string | undefined {
  const rows: string[] = [];
  for (const line of report.split("\n")) {
    const t = line.trim();
    if (!t.startsWith("|")) continue;
    const cells = t.split("|").slice(1, -1).map((c) => c.trim());
    const sevAt = cells.map((c) => SEVERITY.exec(c)?.[1]?.toLowerCase());
    // A blocking severity outside the second column means the table did not parse as expected: keep the old route.
    if (sevAt.some((s, i) => i !== 1 && s !== undefined && BLOCKING.has(s))) return undefined;
    const sev = sevAt[1];
    if (sev === undefined || !BLOCKING.has(sev)) continue;
    const paths = findingPaths(cells[0] ?? "");
    if (paths.length === 0 || !paths.every(underTests)) return undefined;
    rows.push(`${cells[0] ?? ""} (${sev}): ${cells[2] ?? ""}`);
  }
  return rows.length > 0 ? rows.join(" | ").slice(0, 2000) : undefined;
}

/** Allowed under tests/: .ts, .tsx and .json files whose name does not start with tmp_ or scratch. */
export function isTestFile(path: string): boolean {
  return /\.(ts|tsx|json)$/.test(path) && !/^(tmp_|scratch)/i.test(basename(path));
}

/** Changed files under tests/ that still exist in the worktree and are not test files (deletions are fine). */
export function nonTestFiles(worktree: string, changed: readonly string[]): string[] {
  return changed.filter((p) => p.startsWith("tests/") && existsSync(join(worktree, p)) && !isTestFile(p)).sort();
}
