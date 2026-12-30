import type { Config, EngineEvent as CoreEvent, FailureKind, QueueItem } from './contract.ts'

/**
 * Newline-delimited JSON for `transcriber serve`, the stdio adapter.
 * A request is `{ id, op, input }`, where `op` is any operation in contract.ts.
 * The data shapes and operations themselves are declared once, in contract.ts.
 */
export type { Check, ItemNames, QueueItem, Review, TrackName, TrackPreview } from './contract.ts'

/**
 * An older request shape `serve` still accepts: `{ id, type, ...input }`, with these names for the same operations.
 * It is transport syntax only (each maps to one operation, validated the same way). The SwiftUI app that sent it is gone;
 * what still uses it is core.test.ts, which pins the stdio adapter's behaviour from before the operations were named.
 */
export const legacyCommands: Readonly<Record<string, string>> = {
  add: 'queue.add', advance: 'queue.advance', setNames: 'queue.setNames', play: 'queue.play',
  cancel: 'queue.cancel', cancelAll: 'queue.cancelAll', remove: 'queue.remove', clearFinished: 'queue.clearFinished',
  refresh: 'queue.refresh', items: 'queue.list', getConfig: 'config.get', saveConfig: 'config.save', check: 'setup.check',
}

export type Reply =
  | { type: 'reply'; id: string; ok: true; value: unknown }
  | { type: 'reply'; id: string; ok: false; error: { code: string; message: string; kind?: FailureKind } }
export type EngineEvent =
  | Reply
  | { type: 'ready'; configPath: string; config: Config; items: QueueItem[] }
  | CoreEvent
