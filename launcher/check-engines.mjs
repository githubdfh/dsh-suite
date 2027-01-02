/**
 * Evaluate every non-official profile plugin's DSH version requirement
 * against a target DSH version. Read-only; prints one JSON object.
 *
 * Usage: node check-engines.mjs <targetVersion> [profileDir] [dshRoot]
 *
 * Mirrors the loader's compatibility rules (dsh-doc/references/dsh-version.md):
 *  - engines.dsh, when present, alone decides; an empty/invalid/workspace:
 *    range rejects every version;
 *  - without engines.dsh, every @deepseek-ai/dsh or @deepseek-ai/dsh-*
 *    peerDependencies range must match;
 *  - a plugin with neither declaration loads on any version.
 * Prerelease targets participate in ranges: the loader calls
 * `semver.satisfies(version, range, { includePrerelease: true })` (see
 * @deepseek-ai/dsh-app-boot lib/index.js `satisfies`), so `*` happily accepts
 * `0.3.0-rc.2`. Plain semver without includePrerelease would wrongly reject it.
 * The gate must mirror the loader exactly or it will false-block an update that
 * DSH would have loaded (observed 2026-12-15 with dsh-cost-meter@1.9.117).
 *
 * Exit codes: 0 evaluation produced (see per-plugin `satisfied`), 2 structural
 * error (profile/manifest/semver unavailable).
 */

import { readFileSync, existsSync } from 'node:fs'
import { join, isAbsolute, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { homedir } from 'node:os'

const TARGET = process.argv[2]
const HOME = homedir()
const NPM_GLOBAL = join(process.env.APPDATA || join(HOME, 'AppData', 'Roaming'), 'npm', 'node_modules')
const PROFILE = process.argv[3] ?? join(HOME, '.dsh', 'profiles', 'web')
const DSH_ROOT = process.argv[4] ?? join(NPM_GLOBAL, '@deepseek-ai', 'dsh')

function fail(message) {
  process.stdout.write(JSON.stringify({ error: message }) + '\n')
  process.exit(2)
}

if (!TARGET || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(TARGET)) fail(`bad target version: ${TARGET}`)

let semver
try {
  semver = (await import(pathToFileURL(join(DSH_ROOT, 'node_modules/semver/index.js')).href)).default
} catch (error) {
  fail(`semver not loadable from the DSH install: ${error.message}`)
}
if (!semver?.satisfies) fail('semver module has no satisfies()')

let profilePkg
try {
  profilePkg = JSON.parse(readFileSync(join(PROFILE, 'package.json'), 'utf8'))
} catch (error) {
  fail(`profile package.json unreadable: ${error.message}`)
}

/** Resolve the manifest the loader would actually read for one dependency. */
function manifestPath(name, spec) {
  if (typeof spec === 'string' && (spec.startsWith('link:') || spec.startsWith('file:'))) {
    const raw = spec.slice(spec.indexOf(':') + 1)
    const dir = isAbsolute(raw) ? raw : resolve(PROFILE, raw)
    const direct = join(dir, 'package.json')
    if (existsSync(direct)) return direct
  }
  const installed = join(PROFILE, 'node_modules', name, 'package.json')
  if (existsSync(installed)) return installed
  return null
}

/** Same predicate as @deepseek-ai/dsh-app-boot `satisfies`: prereleases participate. */
function dshSatisfies(range) {
  return typeof range === 'string' && range.trim() !== '' && semver.satisfies(TARGET, range, { includePrerelease: true })
}

const WORKSPACE_RUNTIME = new Set(['workspace:^', 'workspace:~', 'workspace:*'])

/** Decide one manifest against the target, exactly like the loader. */
function evaluate(manifest) {
  const engines = manifest.engines?.dsh
  if (engines !== undefined) {
    if (typeof engines !== 'string') return { kind: 'engines.dsh', range: String(engines), satisfied: false, note: 'non-string engines.dsh (malformed)' }
    return { kind: 'engines.dsh', range: engines, satisfied: dshSatisfies(engines) }
  }
  const peers = manifest.peerDependencies ?? {}
  const dshPeers = Object.entries(peers).filter(([name]) => name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-'))
  if (dshPeers.length === 0) return { kind: 'none', range: null, satisfied: true }
  const ranges = Object.fromEntries(dshPeers)
  // For peers only, workspace:^/~/* mean "the current runtime" (loader rule).
  const satisfied = dshPeers.every(([, range]) => dshSatisfies(WORKSPACE_RUNTIME.has(range) ? TARGET : range))
  return { kind: 'peerDependencies', range: ranges, satisfied }
}

const plugins = []
for (const [name, spec] of Object.entries(profilePkg.dependencies ?? {})) {
  if (name.startsWith('@deepseek-ai/')) continue // official packages ship with the installation
  const path = manifestPath(name, spec)
  if (!path) {
    plugins.push({ name, spec, manifestPath: null, satisfied: false, note: 'manifest not found' })
    continue
  }
  let manifest
  try {
    manifest = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    plugins.push({ name, spec, manifestPath: path, satisfied: false, note: `manifest unreadable: ${error.message}` })
    continue
  }
  const verdict = evaluate(manifest)
  plugins.push({ name, version: manifest.version ?? null, spec, manifestPath: path, ...verdict })
}

process.stdout.write(JSON.stringify({ target: TARGET, profile: PROFILE, plugins }, null, 2) + '\n')
