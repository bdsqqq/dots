export type ProcessResult = {
  command: string[];
  stdout: string;
  stderr: string;
  exitCode: number;
};

export async function runProcess(command: string[], options: { cwd?: string; env?: Record<string, string | undefined> } = {}): Promise<ProcessResult> {
  const proc = Bun.spawn(command, {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { command, stdout, stderr, exitCode };
}

export async function requireProcess(command: string[], options: { cwd?: string; env?: Record<string, string | undefined> } = {}) {
  const result = await runProcess(command, options);
  if (result.exitCode !== 0) {
    throw new Error(`process failed (${result.exitCode}): ${result.command.join(" ")}\n${result.stderr}`);
  }
  return result;
}
