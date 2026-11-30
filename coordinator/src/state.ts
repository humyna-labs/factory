// The deterministic task state machine (P-01). Pure functions only; tested in test/state.test.ts.

export const STAGES = ["tests", "impl", "verify", "review", "compliance", "pr"] as const;
export const TERMINAL_STATES = ["auto-merge", "needs-human", "escalated"] as const;
export const STATES = ["ready", ...STAGES, ...TERMINAL_STATES] as const;

export type Stage = (typeof STAGES)[number];
export type TerminalState = (typeof TERMINAL_STATES)[number];
export type State = (typeof STATES)[number];
export type Risk = "low" | "high";

export const DEFAULT_MAX_IMPL_ATTEMPTS = 3;
/**
 * QA re-runs allowed per task after the builder reports a defective test (jd2cv-m1). 2 since BL-36 (owner,
 * 2026-11-27 07:50 SGT): one re-run was not enough five times (resume-sg #38, #11 twice, #42, #41).
 */
export const MAX_TEST_REWRITES = 2;

export function isTerminal(s: State): s is TerminalState {
  return (TERMINAL_STATES as readonly string[]).includes(s);
}

export function stateLabel(s: State): string {
  return `factory:${s}`;
}

export interface TransitionContext {
  /** Number of builder attempts already made for this task (1 after the first impl run). */
  implAttempts: number;
  maxImplAttempts: number;
  risk: Risk;
  /** The failed stage was the builder reporting a test that contradicts the issue (Test-defect:). */
  testDefect?: boolean;
  /** QA re-runs already made for this task after a test defect. */
  testRewrites?: number;
  /** F01a/F01b: the failure is a harness integrity problem (a gate changed files); escalate at once. */
  escalateNow?: boolean;
  /** F18: the failed review's blocker and major findings all name only tests/ paths. */
  testFindingsOnly?: boolean;
  /** F18: QA left files under tests/ that are not tests (not .ts/.tsx/.json, or tmp_* / scratch*). */
  badTestFiles?: boolean;
}

/** Stages whose failure sends the task back to the builder. */
const RETRYABLE: readonly Stage[] = ["impl", "verify", "review", "compliance"];

/**
 * Next state after a stage finished.
 * ready -> tests -> impl -> verify -> review -> compliance -> pr -> auto-merge | needs-human
 * Any retryable failure -> impl while attempts remain, else escalated.
 * A failure in tests (QA) or pr escalates at once.
 * A builder failure that names a defective test goes back to tests up to MAX_TEST_REWRITES times per task: the
 * builder may not edit tests, so retrying impl cannot fix it (jd2cv-m1, resume-sg#4).
 * F18 (owner, 2026-11-29; resume-sg#84): within the same QA rewrite limit, a failed review whose blocker and major
 * findings are all under tests/ goes back to tests, and so does a tests stage that left non-test files under tests/.
 * With the rewrites used up, the usual rule applies (review: impl while attempts remain; tests: escalated).
 */
export function transition(state: State, passed: boolean, ctx: TransitionContext): State {
  if (isTerminal(state)) throw new Error(`no transition out of terminal state ${state}`);
  if (state === "ready") return "tests";
  if (passed) {
    switch (state) {
      case "tests":
        return "impl";
      case "impl":
        return "verify";
      case "verify":
        return "review";
      case "review":
        return "compliance";
      case "compliance":
        return "pr";
      case "pr":
        return ctx.risk === "low" ? "auto-merge" : "needs-human";
    }
  }
  if (ctx.escalateNow === true) return "escalated";
  const rewriteLeft = (ctx.testRewrites ?? 0) < MAX_TEST_REWRITES;
  if (state === "impl" && ctx.testDefect === true && rewriteLeft) return "tests";
  if (state === "review" && ctx.testFindingsOnly === true && rewriteLeft) return "tests";
  if (state === "tests" && ctx.badTestFiles === true && rewriteLeft) return "tests";
  if ((RETRYABLE as readonly State[]).includes(state)) {
    return ctx.implAttempts < ctx.maxImplAttempts ? "impl" : "escalated";
  }
  return "escalated";
}
