// F21 (resume-sg#88, 2026-11-30): the QA and builder prompts told the roles to narrow a test run with
// `pnpm test -- <file>` and `pnpm test -- -t "<name>"`. pnpm passes the `--` on to vitest, which then ignores the filter
// and runs the whole suite (resume-sg: 80 files, 2490 tests instead of 1 file). #88's QA spent its 80 turns on full runs.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROLES = join(import.meta.dirname, "..", "..", "roles");
const roleFiles = readdirSync(ROLES).filter((f) => f.endsWith(".md"));

describe("F21: role prompts narrow a package script without a bare --", () => {
  it("the role folder holds the QA and builder prompts", () => {
    expect(roleFiles).toEqual(expect.arrayContaining(["qa.md", "builder.md"]));
  });
  it.each(roleFiles)("%s never tells a role to run `pnpm <script> -- <filter>`", (f) => {
    const text = readFileSync(join(ROLES, f), "utf8");
    expect(text.match(/pnpm (test|e2e|lint|typecheck) -- [^`]/g) ?? []).toEqual([]);
  });
  it("QA is told the working form for one file, and the builder for one test name", () => {
    expect(readFileSync(join(ROLES, "qa.md"), "utf8")).toContain("`pnpm test <file>`");
    expect(readFileSync(join(ROLES, "builder.md"), "utf8")).toContain('`pnpm test -t "<test name>"`');
  });
});
