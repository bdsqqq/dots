import { join } from 'node:path'

/** The command that runs this same program again with other arguments: node, the live cli.ts, then the arguments. */
export function selfCommand(args: readonly string[]): string[] {
  return [process.execPath, ...process.execArgv, join(import.meta.dirname, 'cli.ts'), ...args]
}
