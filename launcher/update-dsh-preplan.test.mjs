import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync(new URL('./update-dsh.ps1', import.meta.url), 'utf8')

test('update preplan uses the top-level node command, not the compaction function local', () => {
  const nodeAssignment = source.indexOf('$nodeCommand = Get-Command node')
  const plannerStart = source.indexOf('$pluginPlanner = Join-Path')
  const gatePlanStart = source.indexOf('if ($gatePlanFile)', plannerStart)

  assert.ok(nodeAssignment >= 0, 'top-level node command resolution must exist')
  assert.ok(plannerStart > nodeAssignment, 'planner wiring must follow node resolution')
  assert.ok(gatePlanStart > plannerStart, 'gate plan handoff must follow the preplan block')

  const block = source.slice(plannerStart, gatePlanStart)
  assert.match(block, /Invoke-NativeCapture -FilePath \$nodeCommand\.Source/)
  assert.doesNotMatch(block, /\$node\.Source|\$node\s+-and/)
  assert.match(block, /plugin update preplan: \$compatibleCount compatible update\(s\) available for gate/)
  assert.match(block, /plugin update preplan skipped: planner or policy file is missing/)
})

test('compaction sync keeps its node lookup local and does not shadow the preplan variable', () => {
  const fnStart = source.indexOf('function Sync-CompactionPreset')
  const fnEnd = source.indexOf('function Update-RegistryPlugins', fnStart)
  assert.ok(fnStart >= 0 && fnEnd > fnStart, 'Sync-CompactionPreset function must exist')

  const fn = source.slice(fnStart, fnEnd)
  assert.match(fn, /\$compactionNode = Get-Command node/)
  assert.doesNotMatch(fn, /\$node\b/)
})
