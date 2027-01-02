# activity traces

`pi.activity-span.v3` native custom entries explain completed work without copying bodies into telemetry or adding model context. each entry is a `pi-telemetry` `StoredSpan`: it carries a runtime workflow and meaningful step, local session/activity/run/turn ownership, executing node/process, selected catalog model versus completed-assistant identity, structural input/output summaries, monotonic timing and a safe outcome. issue, task and business context remain unavailable; prompts are not metadata sources.

observation sits at the native shared tool boundary, not individual registrations: builtins, new extension tools, MCP and codemode's nested calls follow the same path. a tool name outside the diagnostic alphabet (letters, digits and `_.:|/-`, at most 160 units) is recorded as `sha256:` plus 16 hex digits of its digest, so calls still group without copying the name; names over 1,024 units are `unavailable`. a tool call ID outside that alphabet is recorded the same way, as is the `parentToolCallId` of the calls nested under it, so parentage and `piSpawn` ownership still follow the native ID; only a call whose ID exceeds 1,024 units goes unrecorded, and it is counted in `spansDropped`. `piSpawn` transports a bounded opaque carrier and allowlisted caller snapshot to the child's own observer. both processes must load this extension normally. the first activity a child process completes after startup has the observed parent tool as execution parent; every later activity, including those after tree navigation, starts its own trace and links to that tool instead, and all activities after a reload only link. the inherited caller context is kept for the life of the session. every child completion repeats inherited context, but has its own local execution identity. transport is diagnostic, never authority. no child transcript or foreign journal is copied.

short-lived reference recorders own clocks, settlement, IDs and propagation; the journal adapter admits at most 2,048 operations per activity and 128 simultaneously active operations, retaining no completed-span collection. summaries inspect at most 16 content blocks and no arbitrary input fields. admission losses and sink failures appear on the activity completion. native persistence still grows with recorded activities, and abrupt exit can lose unfinished work. failed appends do not fail tools; the active SDK patch also rolls back partial JSONL suffixes so subsequent native parents stay valid.

generation spans cover turn setup through normalized assistant completion, not HTTP requests or provider retries. first output is normalized text/thinking, not provider first-token latency. selected virtual models are not claimed as actual providers; observed identity is assistant-message metadata, not transport verification. an independently aborted nested call exposes only a generic tool error. UI hooks expose one combined wait window, not per-tool ownership; overlapping prompts share it, and windows are matched to their ends in arrival order. a repeated native tool call ID keeps its first span and the repeat is not recorded. manual compaction aborts the run first, so its span is a separate root that starts after the cancelled activity, never a child of the tool that requested it. automatic compaction does not abort: threshold compaction between turns and overflow recovery between a failed run and its retry are children of the activity, siblings of its runs, in the same trace; under a virtual model the threshold check runs after the turn has started, so that turn's generation window includes it. a compaction the SDK performs while preparing the next run, before that run's activity exists, is its own root like a manual one. a detached nested call still in flight keeps its owner across any of these, and is closed `interrupted` if its activity settles first. durations overlap: execution parents, not journal `parentId` or wall-clock containment across processes, define the tree. persisted spans can be passed directly to `pi-telemetry/render`; there is no collector, sidecar store, or model/HTTP instrumentation here.

when admission drops an operation, everything under it is lost with it: nested calls of a dropped tool, and the generation and tools of a dropped turn, are skipped, never attached to another ancestor. recorded spans therefore always have a recorded parent, but a truncated activity is incomplete rather than mis-shaped. `spansDropped` on the activity completion counts both the admission losses and the work skipped under them; check it before reading a tree as complete. compaction and UI waits attach to the activity itself, so they are subject only to their own admission. a tool's outcome follows the SDK's finalized result: one that returns successfully after an abort is `ok`, and `cancelled` means it failed while the agent signal was aborted. `agentAborted` marks every tool that ended under an aborted signal; neither field proves the tool stopped early.

## tool failure causes

`failureCategory` cannot tell failures apart: a policy rejection, a missing working directory and a crash are all `tool_error`. `failureCause` can. the span stays small because the session file already holds the result: this extension exists to "explain completed work without copying bodies into telemetry or adding model context". a cause is new information in queryable form, so it belongs on the span; the error text is a copy, so it does not.

### the cause

a failed tool span gains `failureCause`, one code from a closed set. ok spans do not carry it, nor do calls closed `interrupted` before they ended.

- `policy_rejected`: a `tool-policy.json` rule rejected the call. stated by bash and read. also sets `policyRule`.
- `invalid_arguments`: the tool ran and refused its own input: bash's timeout range and missing working directory, read's inverted `read_range`.
- `timeout`, `aborted`, `nonzero_exit`, `signal_exit`, `spawn_error`: bash's existing process `errorKind`, restated. `aborted` also covers a background command whose signal was already aborted when it was launched: bash spawns it, then checks the signal, kills it and returns the failure.
- `not_executed`: the SDK never called `execute` (no `durationMs`): unknown tool, schema validation, a blocking `tool_call` hook, or an abort before start. the SDK reduces all four to text, so they stay one code.
- `unknown`: the tool ran and failed without a valid statement. every thrown error lands here, including bash's failure to start a background command.

precedence: a valid statement, else `not_executed` when `durationMs` is absent, else `unknown`. `failureCategory` and `outcome` keep their current values and rules; `cancelled` still comes from the agent signal, and the cause sits beside it.

### how a tool states it

one contract in `packages/core/tool-failure`: the cause list, a helper that builds the failed result, and the validator this extension reads with. the statement is `details.failure = { cause, policyRule? }` on a returned result with `isError: true`.

it has to be a returned result. the SDK turns a thrown error into `{ content: [text], details: {} }`, keeping only `error.message`, so a typed error never reaches `tool_execution_end`. bash therefore returns its policy rejection, timeout-range and working-directory failures instead of throwing; the text the model sees does not change. read already returned its failures.

a returned failure differs from a throw in one more way: `withPromptPatch` gives it `structuredContent`, and a codemode script's call then resolves instead of rejecting. the helper sets `structuredContent: undefined`, which `withPromptPatch` leaves alone on an error result, so scripts still reject on a refused bash call.

### where it is read

in the existing `tool_execution_end` handler, from `event.result.details.failure`, through the validator. direct calls and codemode's nested calls emit that event with the same finalized result, so nested calls need nothing extra. this is the only field of `details` the extension reads. the read is guarded (a throwing getter yields `unknown`), a cause outside the set yields `unknown`, and a `policyRule` that is malformed or beside another cause is dropped. the telemetry schema's `values` only type the attributes; nothing checks them at runtime, so the validator is the only guard.

### the rule identifier

`policyRule` is the rule's `id` when the rule has one matching `^[a-z0-9][a-z0-9._-]{0,47}$`, otherwise `sha256:` plus 16 hex digits of a digest over the rule's `tool`, `matches` (keys sorted, single patterns as one-element lists) and `action`. `evaluateToolPolicy` returns it with a reject verdict; `policyRuleIdentifier` computes it.

ids in `tool-policy.json` must be unique, or a span cannot say which rule rejected the call. a test in `packages/core/tool-policy` checks that no two rules in the file share an identifier; loading does not check, so a duplicate never disables the policy on a live host.

- the three reject rules in `tool-policy.json` have ids: `git-add-all`, `force-push` and `rm`. spans from before they were added carry digests.
- a rule without an id still works: it gets a digest.
- reordering changes neither form. rewording `message` changes neither. editing a pattern changes the digest; an `id` survives it.
- a digest is resolved by hashing the rules of the `tool-policy.json` revision in git at the span's time.
- an id makes spans readable without that lookup. giving one to a rule that lacks it edits a file live on every host and switches that rule from digest to id once, so it is a separate, owner-approved change.
- index was rejected: inserting a rule renumbers every later one. the pattern text was rejected: it is outside the diagnostic alphabet and unbounded.

### from a failed span to its error text

the text stays where the SDK puts it, in the same session file. no pointer or excerpt is added.

- direct call: the `message` entry with `role: "toolResult"` and `message.toolCallId` equal to the span's `toolCallId`.
- nested call: `nestedCalls.calls[]` on the tool result of the model-issued call that owns it (follow `parentToolCallId` up to the `assistant` span); the record with `id` equal to the span's `toolCallId` has `error`, cut by the SDK at 500 units.

checked against 269 local session files: 1,022 of 1,022 failed direct spans had exactly one such result, and 445 of 445 failed nested spans had a record with `error` (276 at the 500 cap). no id in them was digested.

### compatibility

the entry type stays `pi.activity-span.v3`. both attributes are optional additions to `endAttributes`; no existing attribute is renamed, repurposed or given new values, so a v3 reader that ignores unknown attributes reads old and new entries alike. old entries have no `failureCause`; read that as not recorded, not as `unknown`.

### tests (inline)

- a bash call rejected by a mocked policy yields `failureCause: "policy_rejected"` and the expected `policyRule`, for a rule with an `id` and for one without; the same through read.
- the same rejection made from a codemode script yields the same two attributes on the `nested_tool` span, and that span's `toolCallId` finds its `error` in the owner's `nestedCalls`.
- a bound test: a tool failing with a 100,000-unit message, and one returning oversized or off-set `details.failure` values, yields a span whose serialized entry stays under 2,048 units (the fixture's measure about 1,650; the largest of 37,274 live tool spans was 1,772) and contains no 64-unit slice of the message; the failed direct span still finds its tool result by `toolCallId`.
- the rule identifier: stable across reorder and `message` edits, changed by a pattern edit, and an out-of-shape `id` falls back to the digest.
- a bash call refused inside a codemode script still rejects there.

### risks and open questions

- a `tool_result` hook may replace `details`; the statement is then lost and the cause is `unknown`.
- the join breaks in three known cases: an id outside the diagnostic alphabet is digested on the span, the SDK records at most 256 nested calls per model-issued call, and an interrupted run can leave a span without a result. the cause code is all that remains there.
- read's secret-file refusal and binary-file note are guards in code, not policy rules. they stay `unknown` until someone decides whether they deserve a code.
- `details.failure` is persisted with the tool result, a few dozen bytes per failure.
- MCP and builtin tools state nothing, so their failures are `unknown` or `not_executed` until they adopt the helper.
