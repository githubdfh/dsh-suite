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
 * SemVer prerelease semantics are the standard ones (a prerelease target only
 * matches a comparator carrying a prerelease on the same core tuple), which is
 * what the loader's examples describe.
 *
 * Exit codes: 0 evaluation produced (see per-plugin `satisfied`), 2 structural
 * error (profile/manifest/semver unavailable).
 */

import { readFileSync, existsSync } from 'node:fs'
import { join, isAbsolute, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const TARGET = process.argv[2]
const PROFILE = process.argv[3] ?? '%USERPROFILE%/.dsh/profiles/web'
const DSH_ROOT = process.argv[4] ?? '%USERPROFILE%/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh'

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

/** Decide one manifest against the target, exactly like the loader. */
function evaluate(manifest) {
  const engines = manifest.engines?.dsh
  if (engines !== undefined) {
    if (typeof engines !== 'string') return { kind: 'engines.dsh', range: String(engines), satisfied: false, note: 'non-string engines.dsh (malformed)' }
    if (engines.trim() === '' || engines.startsWith('workspace:') || semver.validRange(engines) === null) {
      return { kind: 'engines.dsh', range: engines, satisfied: false, note: 'empty/invalid/workspace range rejects every version' }
    }
    return { kind: 'engines.dsh', range: engines, satisfied: semver.satisfies(TARGET, engines) }
  }
  const peers = manifest.peerDependencies ?? {}
  const dshPeers = Object.entries(peers).filter(([name]) => name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-'))
  if (dshPeers.length === 0) return { kind: 'none', range: null, satisfied: true }
  const ranges = Object.fromEntries(dshPeers)
  const satisfied = dshPeers.every(([, range]) => semver.validRange(range) !== null && semver.satisfies(TARGET, range))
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
