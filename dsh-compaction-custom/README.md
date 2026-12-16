# Checkpoint compaction

Replaces the shipped summarization directive with a fixed three-section
checkpoint, so a compacted conversation keeps what the next turn needs:

1. **需求原文** — the user's requirements, quoted verbatim and never paraphrased.
2. **关键事实清单** — verified paths, commands, versions, numbers, config rules, decisions.
3. **当前状态** — finished subtasks (outcome only), the current subtask, the next step.

Raw tool output, logs, and intermediate reasoning are dropped rather than
summarized.

## How it works

`index.js` subclasses `BasicCompactionEngine` from
`@deepseek-ai/dsh-compaction-basic` and overrides `summarize()`, the single
extension point that package documents. Trigger policy, retention, the logged
`compaction/*` bracket transaction, and tool-result pruning stay with the
shipped engine, so `/compact`, pressure compaction, overflow recovery, and
model-switch compaction all use this directive.

`cordis.patch.yml` overrides the shipped agent preset declarations so this
backend is mounted where the presets mount compaction. It is **generated**:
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
- The generator discovers all shipped presets; the five known ones are
  required, an upstream addition without a compaction row is skipped with a
  note.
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

## Settings

The engine inherits the shipped configuration, including `thresholdRatio`
(default `0.8`), `retainRatio`, `headroomTokens`, `maxTokens`,
`summarizationProvider`, `summarizationModel`, `compactionRetries`,
`maxOverflowRetries`, `auto`, and `modelPolicies`.

## Limitations

- A per-route `maxTokens` override in `modelPolicies` is not applied to the
  summary call; the resolved global cap is used.
- The summary route falls back to the latest request header before the
  `AgentOptions` pair. The shipped engine prefers the route recorded on the
  latest assistant message, which this override cannot read.
- Compaction still runs at a step boundary. DSH has no subtask hook, so
  "compact when a subtask finishes" means "compact at the next step boundary
  above the threshold", not an explicit completion signal.
