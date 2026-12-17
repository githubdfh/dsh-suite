/**
 * Regression tests for check-engines.mjs against the DSH loader's real rules.
 *
 * Background: 2026-12-15 dsh-cost-meter@1.9.117 declares `engines.dsh: "*"`.
 * SemVer's default mode does not let a prerelease target match `*`, so the
 * gate false-blocked the already-installed rc.2. The loader calls
 * `semver.satisfies(version, range, { includePrerelease: true })` — these
 * cases pin that behaviour (and the other loader rules) down.
 *
 * Usage: node check-engines.test.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const EVALUATOR = join(HERE, 'check-engines.mjs')
const DSH_ROOT = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'npm', 'node_modules', '@deepseek-ai', 'dsh')
const root = mkdtempSync(join(tmpdir(), 'dsh-engines-test-'))

function makeProfile(name, plugins) {
  const profile = join(root, name)
  mkdirSync(join(profile, 'node_modules'), { recursive: true })
  const dependencies = {}
  for (const [id, manifest] of Object.entries(plugins)) {
    const dir = join(profile, 'plugins', id.replace('/', '__'))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: id, version: '1.0.0', ...manifest }))
    dependencies[id] = 'link:' + dir.replace(/\\/g, '/')
  }
  writeFileSync(join(profile, 'package.json'), JSON.stringify({ name: 'fixture', private: true, dependencies }))
  return profile
}

function evaluate(target, plugins) {
  const profile = makeProfile('p' + Math.random().toString(36).slice(2), plugins)
  const r = spawnSync(process.execPath, [EVALUATOR, target, profile, DSH_ROOT], { encoding: 'utf8' })
  if (r.status !== 0) throw new Error('evaluator exit ' + r.status + ': ' + r.stdout + r.stderr)
  return JSON.parse(r.stdout).plugins
}

let failures = 0
function expect(label, actual, wanted) {
  const ok = actual === wanted
  if (!ok) failures++
  console.log((ok ? 'PASS ' : 'FAIL ') + label + ' -> ' + actual + (ok ? '' : ' (expected ' + wanted + ')'))
}

try {
  // loader: explicit ranges and the includePrerelease flag
  let p = evaluate('0.3.0-rc.2', {
    'star': { engines: { dsh: '*' } },
    'caret03': { engines: { dsh: '^0.3.0-alpha.1' } },
    'empty': { engines: { dsh: '' } },
    'workspace-engine': { engines: { dsh: 'workspace:*' } },
  })
  const byName = Object.fromEntries(p.map(x => [x.name, x]))
  expect('engines "*" accepts prerelease 0.3.0-rc.2', byName.star.satisfied, true)
  expect('engines ^0.3.0-alpha.1 accepts 0.3.0-rc.2', byName.caret03.satisfied, true)
  expect('engines "" rejects', byName.empty.satisfied, false)
  expect('engines workspace:* rejects', byName['workspace-engine'].satisfied, false)

  p = evaluate('0.4.0', {
    'star': { engines: { dsh: '*' } },
    'caret03': { engines: { dsh: '^0.3.0-alpha.1' } },
    'open': { engines: { dsh: '>=0.3.0-0' } },
  })
  const b2 = Object.fromEntries(p.map(x => [x.name, x]))
  expect('engines "*" accepts 0.4.0 (semver wildcard)', b2.star.satisfied, true)
  expect('engines ^0.3.0-alpha.1 rejects 0.4.0 (caret minor lock)', b2.caret03.satisfied, false)
  expect('engines >=0.3.0-0 accepts 0.4.0', b2.open.satisfied, true)

  // no engines -> peers decide; workspace:* means the runtime for peers only
  p = evaluate('0.3.0-rc.2', {
    'peer-ok': { peerDependencies: { '@deepseek-ai/dsh-settings': '^0.3.0-alpha.1' } },
    'peer-old': { peerDependencies: { '@deepseek-ai/dsh-settings': '^0.2.3-alpha.1' } },
    'peer-workspace': { peerDependencies: { '@deepseek-ai/dsh-settings': 'workspace:*' } },
    'peer-both': { peerDependencies: { '@deepseek-ai/dsh-settings': '^0.3.0-alpha.1', '@deepseek-ai/dsh-tools': '^0.2.3-alpha.1' } },
    'none': {},
  })
  const b3 = Object.fromEntries(p.map(x => [x.name, x]))
  expect('peer ^0.3.0-alpha.1 accepts rc.2', b3['peer-ok'].satisfied, true)
  expect('peer ^0.2.3-alpha.1 rejects rc.2', b3['peer-old'].satisfied, false)
  expect('peer workspace:* means runtime', b3['peer-workspace'].satisfied, true)
  expect('all dsh peers must match', b3['peer-both'].satisfied, false)
  expect('no declaration loads on any version', b3.none.satisfied, true)
} finally {
  rmSync(root, { recursive: true, force: true })
}

console.log(failures === 0 ? 'all cases passed' : failures + ' case(s) failed')
process.exit(failures === 0 ? 0 : 1)
