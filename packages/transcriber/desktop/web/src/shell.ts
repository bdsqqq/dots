/**
 * The native app, when this page is shown inside it. The page works without it (a browser tab);
 * the shell only adds what a page cannot do: real file paths, Finder, the system file panel.
 */
export type ShellMessage = { type: 'add' } | { type: 'reveal'; itemId: string }
export type Shell = { post(message: ShellMessage): void }
type Handler = { postMessage(message: ShellMessage): void }

export function findShell(): Shell | undefined {
  const handler = (window as unknown as { webkit?: { messageHandlers?: { transcriber?: Handler } } }).webkit?.messageHandlers?.transcriber
  return handler ? { post: message => handler.postMessage(message) } : undefined
}
