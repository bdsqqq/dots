import { spawn } from "node:child_process";

export type ProcessResult = {
  command: string[];
  stdout: string;
  stderr: string;
  exitCode: number;
};

export async function runProcess(command: string[], options: { cwd?: string; env?: Record<string, string | undefined> } = {}): Promise<ProcessResult> {
  const [program, ...args] = command;
  if (!program) throw new Error("empty command");
  const child = spawn(program, args, { cwd: options.cwd, env: { ...process.env, ...options.env }, stdio: ["ignore", "pipe", "pipe"] });
  const stdout: Buffer[] = [], stderr: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
  const exitCode = await new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve(code ?? (signal ? 128 : 1)));
  });
  return { command, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8"), exitCode };
}

export async function requireProcess(command: string[], options: { cwd?: string; env?: Record<string, string | undefined> } = {}) {
  const result = await runProcess(command, options);
  if (result.exitCode !== 0) {
    throw new Error(`process failed (${result.exitCode}): ${result.command.join(" ")}\n${result.stderr}`);
  }
  return result;
}
