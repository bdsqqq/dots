import { join } from 'node:path'

/**
 * The command that runs this same program again with other arguments.
 * Compiled (`bun build --compile`), the executable is the program. Run from source, the executable is bun and needs the script.
 */
export function selfCommand(args: readonly string[]): string[] {
  const compiled = Bun.main.startsWith('/$bunfs/')
  return compiled ? [process.execPath, ...args] : [process.execPath, join(import.meta.dir, 'cli.ts'), ...args]
}
