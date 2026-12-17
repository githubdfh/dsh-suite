/**
 * Plan plugin updates for the profile's registry plugins.
 *
 * Reads plugin-update-policy.json ({ plugins: { "<name>": "auto" } }), asks
 * npm for each listed plugin's latest version, and decides whether it is
 * newer than the installed one and whether the candidate is compatible with
 * the DSH version being run. Read-only: prints one JSON object.
 *
 * Usage: node plan-plugin-updates.mjs <profileDir> <dshVersion> <policyFile> [dshRoot]
 *
 * The compatibility predicate mirrors @deepseek-ai/dsh-app-boot
 * `unmetRequirements`: engines.dsh alone decides when present; otherwise every
 * @deepseek-ai/dsh / @deepseek-ai/dsh-* peer must match; prereleases take part
 * in ranges (includePrerelease: true).
 */

import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'

const PROFILE = process.argv[2]
const DSH_VERSION = process.argv[3]
const POLICY = process.argv[4]
const DSH_ROOT = process.argv[5] ?? join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'npm', 'node_modules', '@deepseek-ai', 'dsh')

function out(value) { process.stdout.write(JSON.stringify(value, null, 2) + '\n') }

if (!PROFILE || !DSH_VERSION || !POLICY) {
  out({ error: 'usage: plan-plugin-updates.mjs <profileDir> <dshVersion> <policyFile> [dshRoot]' })
  process.exit(2)
}

let semver
try {
  semver = (await import(pathToFileURL(join(DSH_ROOT, 'node_modules/semver/index.js')).href)).default
} catch (error) {
  out({ error: `semver not loadable from the DSH install: ${error.message}` })
  process.exit(2)
}

let policy, profilePkg
try {
  policy = JSON.parse(readFileSync(POLICY, 'utf8'))
  profilePkg = JSON.parse(readFileSync(join(PROFILE, 'package.json'), 'utf8'))
} catch (error) {
  out({ error: `cannot read policy/profile: ${error.message}` })
  process.exit(2)
}

/** Run npm and parse its JSON output. Prefer npm-cli.js via node (no shell quoting). */
function npmJson(args) {
  const npmCli = join(process.execPath, '..', 'node_modules', 'npm', 'bin', 'npm-cli.js')
  const r = existsSync(npmCli)
    ? spawnSync(process.execPath, [npmCli, ...args], { encoding: 'utf8', windowsHide: true })
    : spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { encoding: 'utf8', windowsHide: true, shell: process.platform === 'win32' })
  if (r.status !== 0) {
    const detail = ((r.stderr || '') + ' ' + (r.stdout || '')).replace(/\s+/g, ' ').trim().slice(0, 400)
    return { error: `npm ${args.join(' ')} exit ${r.status}: ${detail}` }
  }
  const text = (r.stdout || '').trim()
  if (!text) return { error: `npm ${args.join(' ')} returned nothing` }
  try { return { value: JSON.parse(text) } } catch { return { value: text.replace(/^"|"$/g, '') } }
}

const WORKSPACE_RUNTIME = new Set(['workspace:^', 'workspace:~', 'workspace:*'])

/** Same rule as dsh-app-boot unmetRequirements: which requirement, if unmet, or null. */
function unmetRequirement(fields) {
  if (fields.engines && Object.hasOwn(fields.engines, 'dsh')) {
    const range = fields.engines.dsh
    if (typeof range !== 'string') return { requirement: 'engines.dsh (malformed)', range: String(range) }
    const ok = range.trim() !== '' && semver.satisfies(DSH_VERSION, range, { includePrerelease: true })
    return ok ? null : { requirement: 'engines.dsh', range }
  }
  const peers = fields.peerDependencies ?? {}
  for (const [name, range] of Object.entries(peers)) {
    if (name !== '@deepseek-ai/dsh' && !name.startsWith('@deepseek-ai/dsh-')) continue
    if (typeof range !== 'string') return { requirement: `peer ${name} (malformed)`, range: String(range) }
    const eff = WORKSPACE_RUNTIME.has(range) ? DSH_VERSION : range
    const ok = eff.trim() !== '' && semver.satisfies(DSH_VERSION, eff, { includePrerelease: true })
    if (!ok) return { requirement: `peer ${name}`, range }
  }
  return null
}

const entries = []
for (const [name, mode] of Object.entries(policy.plugins ?? {})) {
  if (mode !== 'auto') continue
  const spec = profilePkg.dependencies?.[name]
  if (!spec) { entries.push({ name, status: 'absent', detail: 'not a profile dependency' }); continue }
  if (/^(link:|file:|git|github:|https?:|workspace:|npm:)/i.test(String(spec)) || !semver.validRange(spec)) {
    entries.push({ name, status: 'skipped', detail: `dependency spec is not a registry version: ${spec}` })
    continue
  }
  const manifestPath = join(PROFILE, 'node_modules', name, 'package.json')
  let installed = null
  try { installed = JSON.parse(readFileSync(manifestPath, 'utf8')).version ?? null } catch { installed = null }
  if (!installed) installed = String(spec).replace(/^[\^~=v]/, '')
  if (!semver.valid(installed)) { entries.push({ name, installed, status: 'error', detail: 'installed version unknown' }); continue }

  const latestRes = npmJson(['view', `${name}@latest`, 'version', '--json'])
  if (latestRes.error) { entries.push({ name, installed, status: 'error', detail: latestRes.error }); continue }
  const latest = String(latestRes.value).trim().replace(/^"|"$/g, '')
  if (!semver.valid(latest)) { entries.push({ name, installed, latest, status: 'error', detail: 'npm returned an invalid version' }); continue }

  if (semver.eq(latest, installed)) { entries.push({ name, installed, latest, status: 'up-to-date' }); continue }
  if (semver.lt(latest, installed)) { entries.push({ name, installed, latest, status: 'ahead', detail: 'installed version is newer than npm latest' }); continue }

  // Ask for the whole manifest: `npm view pkg engines peerDependencies --json`
  // omits the engines wrapper when a package has no engines field, which made
  // dshmarket@1.88.2 look compatible with 0.4.0 (peer range ^0.3.0-alpha.1).
  const manifestRes = npmJson(['view', `${name}@${latest}`, '--json'])
  if (manifestRes.error) { entries.push({ name, installed, latest, status: 'error', detail: manifestRes.error }); continue }
  const full = manifestRes.value && typeof manifestRes.value === 'object' ? manifestRes.value : {}
  const meta = { engines: full.engines, peerDependencies: full.peerDependencies }
  const unmet = unmetRequirement(meta)
  if (unmet) {
    entries.push({ name, installed, latest, status: 'incompatible', requirement: `${unmet.requirement}: ${unmet.range}`, dshVersion: DSH_VERSION })
  } else {
    entries.push({ name, installed, latest, status: 'available', dshVersion: DSH_VERSION })
  }
}

out({ profile: PROFILE, dshVersion: DSH_VERSION, plugins: entries })
