/**
 * The public contract: data shapes and every operation the engine offers.
 * Browser-safe: this file imports arktype and nothing else. Handlers live in operations.ts (Node only).
 * CLI, stdio, HTTP, MCP and the browser client are all projected from `contracts`; there is no second catalog.
 */
import { type } from 'arktype'

// ---- data

/** One audio track of a recording, extracted to a small preview file for listening. */
export const TrackPreviewSchema = type({
  /** Zero-based audio-track index: the same numbering the transcription step and the settings use. */
  index: 'number.integer >= 0',
  'title?': 'string',
  codec: 'string',
  channels: 'number',
  'durationSeconds?': 'number',
  /** From ffmpeg volumedetect over the whole track, so a silent track is visible before anyone plays it. */
  'meanVolumeDb?': 'number',
  'maxVolumeDb?': 'number',
  /** A listening copy (low-bitrate AAC) on the server's disk. Transcription never reads it. */
  path: 'string',
  bytes: 'number',
  /** Unguessable name for this listening copy: GET /api/preview/<ticket> plays it. */
  'ticket?': 'string',
})
export type TrackPreview = typeof TrackPreviewSchema.infer

/** A name for one track. An empty name means "leave this track out". */
export const TrackNameSchema = type({ track: 'number.integer >= 0', name: 'string <= 200' })
export type TrackName = typeof TrackNameSchema.infer
const TrackNames = TrackNameSchema.array().atMostLength(64)
/** Names for tracks of several files at once. */
const ItemNames = type({ itemId: 'string > 0', names: TrackNames }).array()
export type ItemNames = typeof ItemNames.infer

export const ReviewSchema = type({ split: 'boolean', tracks: TrackPreviewSchema.array(), names: TrackNameSchema.array() })
export type Review = typeof ReviewSchema.infer

export const QueueItemSchema = type({
  id: 'string',
  path: 'string',
  name: 'string',
  /** staged: waiting for the user to step it forward or press Play. queued: approved, waiting for its turn. */
  status: "'staged' | 'queued' | 'processing' | 'saved' | 'failed' | 'cancelled'",
  /** Only while staged. */
  'review?': ReviewSchema,
  /** The step a staged file's button performs. */
  'next?': "'split' | 'transcribe'",
  /** Actual stage reported by the pipeline, e.g. "transcribing ana (1/2)". Not a percentage. */
  'step?': 'string',
  'output?': 'string',
  'error?': 'string',
  /** Machine-readable reason for a failure when one is known, e.g. "interrupted", "missing-track". */
  'errorCode?': 'string',
  queuedAt: 'string',
  'startedAt?': 'string',
  'finishedAt?': 'string',
})
export type QueueItem = typeof QueueItemSchema.infer

export const CheckSchema = type({ name: 'string', ok: 'boolean', detail: 'string' })
export type Check = typeof CheckSchema.infer

/** A zero-based audio-array index (OBS: 0 mixed, 1 mic, 2 desktop), not an ffprobe stream id. */
export const SpeakerSchema = type({ track: 'number.integer >= 0', name: 'string > 0' })
export type SpeakerTrack = typeof SpeakerSchema.infer
const sharedConfig = {
  version: '1',
  language: 'string > 0',
  vocabulary: 'string[]',
  model: 'string > 0',
  speechDetector: 'string > 0',
  /** Searched after PATH; Finder-launched apps inherit only a minimal PATH. */
  toolDirectories: 'string[]',
  /** Absent in older files; treated as "review". */
  'onDrop?': "'review' | 'immediate'",
  /** Folders the server may read recordings from and list. Absent: the home folder and /Volumes. */
  'allowedRoots?': 'string[]',
} as const
export const ConfigSchema = type({ ...sharedConfig, mode: "'split'", speakers: SpeakerSchema.array().atLeastLength(1) })
  .or({ ...sharedConfig, mode: "'single'", 'speaker?': 'string > 0' })
export type Config = typeof ConfigSchema.infer

// ---- outcomes

/** Expected failures stay distinguishable on every interface. Anything else is an unexpected exception. */
export const failureKinds = ['invalid-input', 'denied', 'not-found', 'conflict', 'unavailable'] as const
export type FailureKind = (typeof failureKinds)[number]
/** `kind` is the class every adapter maps (status code, exit code); `code` is the specific reason. */
export type Failure = { kind: FailureKind; code: string; message: string }
export type Result<T = unknown> = { ok: true; value: T } | { ok: false; failure: Failure }
/** read: changes nothing. write: changes the queue or settings. destructive: discards work that cannot be recovered. */
export type Effect = 'read' | 'write' | 'destructive'

type Contract<I extends type.Any = type.Any, O extends type.Any = type.Any> = {
  summary: string
  input: I
  output: O
  failures: readonly FailureKind[]
  effect: Effect
  /** The `code` reported when the input does not match (default "invalid-input"). */
  invalidCode?: string
  /** CLI presentation only: which input key the positional arguments fill, and whether they are paths (made absolute from the working directory). */
  cli?: { positional: string; paths?: boolean }
  /** Interfaces that do not list this operation. It is a listing choice, not an access control. */
  hide?: readonly ('mcp' | 'browser')[]
}
const op = <I extends type.Any, O extends type.Any>(contract: Contract<I, O>) => contract

const Empty = type({})
const ItemId = type({ itemId: 'string > 0' })
const Ids = type('string[]')

export const ServerStatusSchema = type({
  version: 'string',
  pid: 'number',
  /** null when the engine is not serving HTTP (direct calls, `transcriber serve`). */
  port: 'number | null',
  /** Open event streams. */
  clients: 'number',
  /** The file being transcribed, if any. */
  activeJob: 'string | null',
  /** Worker processes alive right now. Zero means nothing is using the GPU on the server's behalf. */
  children: 'number',
  /** When the server will exit if nothing happens; null while it is needed or when idle exit is off. */
  idleExitAt: 'string | null',
  notices: 'string[]',
})
export type ServerStatus = typeof ServerStatusSchema.infer

export const PathEntrySchema = type({ name: 'string', path: 'string', kind: "'directory' | 'file'", 'size?': 'number', media: 'boolean' })

export const contracts = {
  'queue.list': op({
    summary: 'List every file in the queue, oldest first.',
    input: Empty, output: type({ revision: 'number', items: QueueItemSchema.array() }), failures: [], effect: 'read',
  }),
  'queue.add': op({
    summary: 'Add recordings by absolute path. They wait for review unless mode is "run" (or the setting says immediate); "run" starts transcription, which uses the GPU, also for a file already waiting, with the names it has. Paths must be inside the allowed folders.',
    input: type({ paths: '1 <= string[] <= 500', 'mode?': "'review' | 'run'" }), output: QueueItemSchema.array(),
    failures: ['invalid-input', 'denied', 'conflict', 'unavailable'], effect: 'write', cli: { positional: 'paths', paths: true },
  }),
  'queue.advance': op({
    summary: 'Perform a waiting file\'s next step: split its tracks into listening copies, or (once split) send it to be transcribed with its names. Optional names are applied first.',
    input: type({ itemId: 'string > 0', 'names?': TrackNames }), output: QueueItemSchema,
    failures: ['invalid-input', 'not-found', 'conflict'], effect: 'write', cli: { positional: 'itemId' },
  }),
  'queue.setNames': op({
    summary: 'Name tracks of a split file. Names apply to that file only; an empty name leaves the track out.',
    input: type({ itemId: 'string > 0', names: TrackNames }), output: QueueItemSchema,
    failures: ['invalid-input', 'not-found', 'conflict'], effect: 'write',
  }),
  'queue.play': op({
    summary: 'Send every waiting file to be transcribed (uses the GPU): reviewed files with their names, the rest with the settings. Files reviewed but left unnamed are held back and listed in "skipped". Optional names are applied first; if any is refused, nothing starts.',
    input: type({ 'names?': ItemNames }), output: type({ queued: 'number', skipped: 'string[]' }),
    failures: ['invalid-input', 'not-found', 'conflict'], effect: 'write',
  }),
  'queue.cancel': op({
    summary: 'Cancel one file that has not started. Its typed names and listening copies are discarded.',
    input: ItemId, output: QueueItemSchema, failures: ['invalid-input', 'not-found', 'conflict'], effect: 'destructive', cli: { positional: 'itemId' },
  }),
  'queue.cancelAll': op({
    summary: 'Cancel every waiting file and stop the file being transcribed; its progress is lost. Finished transcripts are kept.',
    input: Empty, output: type({ cancelled: 'number' }), failures: [], effect: 'destructive',
  }),
  'queue.retry': op({
    summary: 'Queue a failed file again with the names it had. An interrupted file may already have a transcript; a retry writes a new one beside it and never overwrites.',
    input: ItemId, output: QueueItemSchema, failures: ['invalid-input', 'not-found', 'conflict'], effect: 'write', cli: { positional: 'itemId' },
  }),
  'queue.remove': op({
    summary: 'Remove one finished row from the list. Transcripts on disk are never touched.',
    input: ItemId, output: Ids, failures: ['invalid-input', 'not-found', 'conflict'], effect: 'write', cli: { positional: 'itemId' },
  }),
  'queue.clearFinished': op({
    summary: 'Remove every finished row from the list. Transcripts on disk are never touched.',
    input: Empty, output: Ids, failures: [], effect: 'write',
  }),
  'queue.refresh': op({
    summary: 'Drop saved rows whose transcript no longer exists on disk. Returns the removed ids.',
    input: Empty, output: Ids, failures: [], effect: 'write',
  }),
  'config.get': op({
    summary: 'Read the settings and where they are stored.',
    input: Empty, output: type({ path: 'string', config: ConfigSchema }), failures: ['unavailable'], effect: 'read',
  }),
  'config.save': op({
    summary: 'Replace the settings. Privileged: this chooses which folders may be read (allowedRoots) and which directories tools are run from (toolDirectories). A rejected save leaves the last good settings in effect.',
    input: type({ config: ConfigSchema }), output: type({ path: 'string', config: ConfigSchema }),
    failures: ['invalid-input'], effect: 'write', invalidCode: 'invalid-config',
  }),
  'setup.check': op({
    summary: 'Check that the tools and model files exist. Runs no model.',
    input: Empty, output: CheckSchema.array(), failures: ['unavailable'], effect: 'read',
  }),
  'paths.list': op({
    summary: 'List one folder inside the allowed folders, to choose recordings by path. Without a directory, lists the first allowed folder.',
    input: type({ 'directory?': 'string' }),
    output: type({ directory: 'string', 'parent?': 'string', roots: 'string[]', entries: PathEntrySchema.array(), truncated: 'boolean' }),
    failures: ['invalid-input', 'denied', 'not-found'], effect: 'read', cli: { positional: 'directory', paths: true },
  }),
  'server.status': op({
    summary: 'Report the server process: version, open clients, running work, and when it will exit if idle.',
    input: Empty, output: ServerStatusSchema, failures: [], effect: 'read',
  }),
  'server.stop': op({
    summary: 'Stop the server. Refused while a file is being transcribed unless force is set; the queue is kept on disk either way.',
    input: type({ 'force?': 'boolean' }), output: type({ stopping: 'boolean' }),
    failures: ['conflict', 'unavailable'], effect: 'destructive', hide: ['mcp', 'browser'],
  }),
} as const

export type OpName = keyof typeof contracts
export type Input<K extends OpName> = (typeof contracts)[K]['input']['infer']
export type Output<K extends OpName> = (typeof contracts)[K]['output']['infer']
export const opNames = Object.keys(contracts) as OpName[]
export const isOpName = (name: string): name is OpName => Object.hasOwn(contracts, name)

/** The one seam every adapter is written against: local (in the engine) or remote (over HTTP). */
export type Invoke = (name: string, input: unknown) => Promise<Result>
export const call = <K extends OpName>(invoke: Invoke, name: K, input: Input<K>) => invoke(name, input) as Promise<Result<Output<K>>>

/** What a client receives on the event stream: a snapshot first, then changes. Each carries the revision it produced. */
export type EngineEvent =
  | { type: 'item'; item: QueueItem }
  /** Finished rows dropped from the list: removed by the user, or their transcript no longer exists. */
  | { type: 'removed'; ids: string[] }
  | { type: 'idle' }
  | { type: 'config'; path: string; config: Config }
  | { type: 'notice'; message: string }
export type Snapshot = { type: 'snapshot'; revision: number; items: QueueItem[]; configPath: string; config: Config | null; configError?: string; server: ServerStatus }
export type StreamEvent = Snapshot | (EngineEvent & { revision: number })

/** The inspectable catalog, as served at GET /api/ops and printed by `transcriber ops`. */
export function catalog() {
  return opNames.map(name => {
    const c: Contract = contracts[name]
    return { name, summary: c.summary, effect: c.effect, failures: [...c.failures], hide: [...(c.hide ?? [])], ...(c.cli ? { cli: c.cli } : {}), input: c.input.toJsonSchema(), output: c.output.toJsonSchema() }
  })
}
