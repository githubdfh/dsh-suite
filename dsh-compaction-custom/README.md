# Layered checkpoint compaction

Version 1.1.2 adapts preset discovery to DSH 0.4.1-alpha.2, where upstream
removed `preset-cordis`. The generator and checker now derive the expected
override set from the installed presets that carry the shipped compaction row;
no preset name is hard-coded. Versions 1.1.1+ also set `retainTail: true` in
the generated rows so `retainRatio: 0.12` remains effective. Runtime logic in
`index.js` and `checkpoint.js` is unchanged.

Replaces the shipped summarization directive with a value-tiered checkpoint, so
a compacted conversation keeps what the next turn needs. Three layers share the
checkpoint, ordered by how expensive their information is to recover:

1. **Model-written handoff** — exact active requirements, distilled facts, and
   the current state, generated from the replayed conversation.
2. **Verbatim user ledger** — the user's own messages from the shadowed span,
   quoted byte-for-byte by the engine rather than paraphrased by a model.
3. **Verbatim skill ledger** — the latest text of each skill loaded through the
   `skill` tool in that span.

Raw tool output, logs, and intermediate reasoning are dropped instead of
summarized. The full originals stay in the append-only session log; the
checkpoint only carries conclusions and the values still needed to act.

## The checkpoint the model sees

The model writes exactly three sections:

- `## 1. 需求原文` — still-active user requirements in the user's own language.
  Replaced requirements are marked `已作废: <reason>`; items quoted from the
  ledger are cited as `[U3]`, etc.
- `## 2. 关键事实清单` — verified paths, commands, versions, numbers, config
  rules, decisions with their reason, and error text needed to recognize a
  problem again. Facts not re-verified in this span are tagged `[旧摘要]` or
  `[未验证]`.
- `## 3. 当前状态` — 已完成 / 进行中 / 下一步 / 未决.

The directive ranks information in three value tiers — **P0 hard
requirements** (never paraphrased or dropped), **P1 distilled knowledge**
(decisions, failed attempts, API rules), **P2 noise** (raw output, narration,
repeated plans, facts that no longer affect a pending action) — and says which
one wins when the word budget is tight. It also tells the model that an earlier
`<compacted-summary>` is a previous checkpoint, not fresh evidence: merge only
what is still true, never copy the old text wholesale, and let the newer user
statement or verified result win a conflict.

After the model's text, the engine appends Markdown ledgers:

- `## 附：用户消息原文（引擎逐字摘录）` — every user-authored message in the
  shadowed span, numbered `[U1]`…, fenced verbatim in conversation order. Only
  `user/message` events with `source.kind === 'user'` qualify; injected context
  (time, runtime context, skill catalog, goals, reminders) and older checkpoints
  are not the user speaking. The newest messages are picked first; if a budget
  forces omissions, the ledger says how many were left out.
- `## 附：已加载技能原文（引擎逐字摘录）` — for each skill loaded through the
  `skill` tool in that span, the latest original `<skill_content>` text,
  deduplicated by name (`[SKILL name]`).

Ledger size is bounded: at most 6,000 characters for user messages and 8,000
for skills, and never more than 40% of the shadowed text's estimated token
count in characters (about 10% of its tokens, at four characters per token).
The proportional cap keeps short compaction ranges safe from the shipped
"summary must be smaller than the shadowed content" check. On the live corpus
the user messages in a shadowed span totaled at most 4,441 characters and the
deduplicated skills at most 7,933; replaying the 18 recent compactions produced
at most 11,691 characters of ledger against that span's 188k–434k tokens.

## How it works

`index.js` subclasses `BasicCompactionEngine` from
`@deepseek-ai/dsh-compaction-basic` and overrides `summarize()`, the single
extension point that package documents. `checkpoint.js` holds the pure,
unit-tested helpers (ledger extraction and rendering, the directive, and route
resolution). Trigger policy, retention, the logged `compaction/*` bracket
transaction, shrink validation, and tool-result pruning stay with the shipped
engine, so `/compact`, pressure compaction, overflow recovery, and model-switch
compaction all use this directive.

`summarize()` resolves its route exactly like the shipped engine: an explicitly
configured summary pair, then the model that produced the latest assistant
message (the answered-route projection), then the latest durable request
header, then the agent options. It also resolves `modelPolicies` against that
conversation target, so a per-model `maxTokens` or summary pair is honoured
rather than silently falling back to the global values. It still makes one
cache-reusing `ctx.llm.stream()` call: the replayed system prompt, tools, and
region messages are unchanged, and only the final instruction message is new.
The ledger blocks are appended to `summary` after the model text; `rawOutput`
remains exactly what the model produced.

### Tool output is handled natively

No third-party context plugin is installed or required. `dsh-base` already
mounts `dsh-spill-local` + `dsh-spill-policy` (inline cap 12,500 estimated
tokens, oversized results saved to a readable file and replaced by a head/tail
preview plus path) and `dsh-compaction-tool-result-pruner` (8,192-char
threshold, 4,096 head, 1,024 tail), applied before summarization. Presets that
carry the pruner also mount it inside their isolated compaction group (on
0.4.1-alpha.2: standard and ptc). This keeps the large tool outputs out of both normal requests and the
summarization input, which is the first and cheapest lever; the custom backend
only has to care about what compaction itself must preserve.

`cordis.patch.yml` overrides the shipped agent preset declarations so this
backend is mounted where the presets mount compaction, with the tuned
`thresholdRatio: 0.5`, explicit `retainTail: true`, and `retainRatio: 0.12`.
Since DSH 0.3.0-rc.4, `retainRatio` is ignored unless `retainTail: true`;
leaving it out makes compaction quote recent dialogue inside the checkpoint
instead of preserving an original tail. With the default 1M adapter window
and the adapter-default 128k output reservation that is a 500,000-token
trigger and a 104,640-token verbatim tail; adjust all three in
`build-preset-patch.mjs` if the routing changes. The patch is **generated**:
run `node build-preset-patch.mjs` after a DSH upgrade so the copied preset
plugin lists pick up any upstream change.

## Sync with the auto-updater

The DSH Win Quick Launcher's `update-dsh.ps1` keeps the generated patch in
sync automatically:

- The generator stamps `# Source DSH version: <version>` into the header.
- After every successful DSH update the updater re-runs the generator
  (forced), and on every up-to-date check it regenerates when the stamp
  differs from the installed version — covering manual `npm install` too.
  `-CheckOnly` reports staleness without writing.
- The generator discovers all shipped presets. Every discovered preset that
  still references the shipped compaction backend is required to yield a valid
  override; one without that backend is skipped with a note. A preset removed
  upstream (such as `preset-cordis` in 0.4.1-alpha.2) is simply absent rather
  than a fatal stale requirement, and new presets are picked up automatically.
- Sync failures are logged as WARN and never fail the DSH update;
  `verify-launcher.ps1` checks freshness, coverage, and structure
  (`node check-patch.mjs`).

The patch lives in this link-installed directory, so regeneration never
touches the DSH installation; a running DSH server is unaffected and the
next start composes the new patch. Manual rebuild:

```powershell
node build-preset-patch.mjs   # optional argument: DSH install root
node check-patch.mjs
```

Changes to `index.js` or `checkpoint.js` take effect at the next profile
recomposition or DSH restart, like any linked host plugin.

## Settings

The engine inherits the shipped configuration, including `thresholdRatio`,
`retainTail`, `retainRatio`, `headroomTokens`, `maxTokens`,
`minSummaryTokens`, `maxPressureFailures`, `summarizationProvider`,
`summarizationModel`, `maxOverflowRetries`, `auto`, and `modelPolicies`.
The presets generated here set `thresholdRatio: 0.5`, `retainTail: true`, and
`retainRatio: 0.12`. `compactionRetries` was removed by DSH 0.3.0-rc.4 and must
not be present (the shipped schema rejects it).

The ledger budgets are constants in `checkpoint.js` (`VERBATIM_USER_CHARS`,
`VERBATIM_SKILL_CHARS`, `SUMMARY_WORD_LIMIT`), not engine config fields, so
the shipped config schema and its validation stay untouched.

## Tests

```powershell
npm test
```

`test/checkpoint.test.mjs` covers the pure helpers; `test/summarize.test.mjs`
drives `summarize()` with a fake LLM stream and proves the route/policy
resolution, single call envelope, ledger append, proportional omission, and
fail-closed cases. The tests import the DSH peer packages, so run them in an
environment where they resolve (this machine has an ignored `node_modules`
junction to the installed DSH's `node_modules`).

## Limitations

- The ledger only covers what the shadowed replayed messages contain. A user
  requirement stated before the range survives only through the model-written
  summary; the engine can only quote what it was given. Messages whose source
  is not `user` (subagent reports, approvals, question replies) are left to the
  summarizer.
- Skills are only captured when their `skill` tool call is inside the shadowed
  range and their result follows the call. If the budget is exceeded, the
  omission note records the count but the omitted text is not recoverable from
  the checkpoint (the raw session log still has it).
- Verbatim ledgers add tokens. The shipped shrink check remains authoritative:
  a summary that is not smaller than the shadowed content still fails, and the
  ledger budget is capped so that a minimal range simply gets a smaller ledger
  (or none).
- Compaction still runs at a step boundary. DSH has no subtask hook, so
  "compact when a subtask finishes" means "compact at the next step boundary
  above the threshold", not an explicit completion signal.
