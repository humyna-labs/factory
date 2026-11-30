import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { childEnv, type ChildKind } from "./env.ts";

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface ExecOptions {
  cwd?: string;
  input?: string;
  timeoutMs?: number;
  kind?: ChildKind;
  env?: Record<string, string>;
  onStdoutLine?: (line: string) => void;
}

export type Exec = (cmd: string, args: string[], opts?: ExecOptions) => Promise<ExecResult>;

/**
 * Run a command with a minimal environment (R-05) and a hard timeout (R-12). Never uses a shell.
 * F20 (resume-sg#88): output is decoded with one StringDecoder per stream, so a multi-byte UTF-8 character split
 * across two pipe chunks stays whole. Decoding each chunk on its own turned such a character into U+FFFD and
 * corrupted the test diff of the fail-first check.
 */
export const exec: Exec = (cmd, args, opts = {}) =>
  new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: childEnv(opts.kind ?? "plain", opts.env),
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const outDec = new StringDecoder("utf8");
    const errDec = new StringDecoder("utf8");
    let pending = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 5000).unref();
    }, opts.timeoutMs ?? 120_000);
    child.stdout.on("data", (d: Buffer) => {
      const text = outDec.write(d);
      stdout += text;
      if (opts.onStdoutLine) {
        pending += text;
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const l of lines) opts.onStdoutLine(l);
      }
    });
    child.stderr.on("data", (d: Buffer) => (stderr += errDec.write(d)));
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: 127, stdout, stderr: stderr + String(err.message), timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const outTail = outDec.end();
      stdout += outTail;
      stderr += errDec.end();
      pending += outTail;
      if (pending && opts.onStdoutLine) opts.onStdoutLine(pending);
      resolve({ code: code ?? 1, stdout, stderr, timedOut });
    });
    // A child may exit before reading stdin; that is not an error of ours.
    child.stdin.on("error", () => undefined);
    child.stdin.end(opts.input ?? "");
  });
