/**
 * Gate integration tests for automatic plugin-update rescue.
 *
 * The gate stays declaration-based without a plan. Only an available candidate
 * in a plan for the exact target may clear a block; malformed, stale, or
 * skipped entries never do. Uses a temporary profile and -ReportOnly.
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const HERE = dirname(fileURLToPath(import.meta.url))
const GATE = join(HERE, 'compat-gate.ps1')
const root = mkdtempSync(join(tmpdir(), 'dsh-compat-gate-test-'))
const profile = join(root, 'profile')
const plugin = join(profile, 'node_modules', 'gate-fixture')
const target = '0.4.0-alpha.2'
const policyFile = join(root, 'compat-policy.json')
const decisionFile = join(root, 'update-blocked.json')

mkdirSync(plugin, { recursive: true })
writeFileSync(join(profile, 'package.json'), JSON.stringify({
  private: true,
  dependencies: { 'gate-fixture': '^1.0.0' },
  dsh: { profile: { bundles: ['gate-fixture'] } },
}))
writeFileSync(join(plugin, 'package.json'), JSON.stringify({
  name: 'gate-fixture',
  version: '1.0.0',
  engines: { dsh: '^0.3.0' },
}))
writeFileSync(policyFile, JSON.stringify({ default: 'block', plugins: { 'gate-fixture': 'block' } }))

function planFile(label, dshVersion, status) {
  const path = join(root, label + '.json')
  writeFileSync(path, JSON.stringify({
    dshVersion,
    plugins: [{ name: 'gate-fixture', status, latest: '2.0.0', source: 'npm', installSpec: 'gate-fixture@2.0.0', dshVersion }],
  }))
  return path
}

function gate(plan) {
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', GATE, '-TargetVersion', target, '-ProfileDir', profile, '-PolicyFile', policyFile, '-DecisionFile', decisionFile, '-ReportOnly']
  if (plan) args.push('-PluginPlanFile', plan)
  return spawnSync('pwsh', args, { encoding: 'utf8', windowsHide: true })
}

let failures = 0
function check(label, ok, detail = '') {
  if (!ok) failures++
  console.log((ok ? 'PASS ' : 'FAIL ') + label + (detail ? ' -> ' + detail : ''))
}

try {
  let result = gate(null)
  check('incompatible installed plugin blocks without a plan', result.status === 4 && /BLOCKED: gate-fixture/.test(result.stdout), result.stdout.trim())

  result = gate(planFile('available', target, 'available'))
  check('available compatible candidate clears the block', result.status === 0 && /AUTO-READY: gate-fixture/.test(result.stdout) && /gate: clear/.test(result.stdout), result.stdout.trim())

  result = gate(planFile('stale', '0.4.0-alpha.1', 'available'))
  check('plan for another DSH target cannot rescue', result.status === 4 && !/AUTO-READY:/.test(result.stdout), result.stdout.trim())

  result = gate(planFile('skipped', target, 'skipped'))
  check('non-available plan entry cannot rescue', result.status === 4 && !/AUTO-READY:/.test(result.stdout), result.stdout.trim())

  const malformed = join(root, 'malformed.json')
  writeFileSync(malformed, '{not json')
  result = gate(malformed)
  check('malformed plan cannot rescue', result.status === 4 && /automatic update candidates ignored/.test(result.stdout), result.stdout.trim())

  check('ReportOnly never writes a decision file', existsSync(decisionFile) === false)
} finally {
  rmSync(root, { recursive: true, force: true })
}

if (failures > 0) {
  console.error(`${failures} test(s) failed`)
  process.exit(1)
}
console.log('all compat-gate tests passed')
