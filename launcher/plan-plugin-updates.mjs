/**
 * Plan updates for the profile's non-official plugins.
 *
 * Discovers every non-official profile dependency, then applies
 * plugin-update-policy.json. Only plugins enabled in dsh.profile.bundles are
 * updated. Active registry dependencies are tracked automatically; a string
 * "auto" entry also tracks one. An object { mode:"auto",
 * source:"github-release", ... } tracks stable GitHub releases from a trusted
 * policy source, verifies the selected mirror tarball's SHA-256 and
 * package.json, and uses that manifest for DSH compatibility.
 *
 * For each source, the highest stable version newer than the installed one
 * whose manifest accepts the target DSH version is selected. If the newest
 * release is incompatible, older stable releases are checked in descending
 * order. A plugin whose source is local or not trusted by policy is reported
 * but never updated. Read-only (apart from network fetches): prints one JSON
 * object.
 *
 * Usage: node plan-plugin-updates.mjs <profileDir|--global-npm> <dshVersion> <policyFile> [dshRoot]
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
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'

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
const GLOBAL_NPM = PROFILE === '--global-npm'
const GLOBAL_ROOT = process.env.DSH_PLUGIN_GLOBAL_ROOT || join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'npm', 'node_modules')
try {
  policy = JSON.parse(readFileSync(POLICY, 'utf8'))
  if (GLOBAL_NPM) {
    // Global npm copies are not profiles, but DSH validates them during
    // plugin installation. Treat each policy entry explicitly marked
    // globalNpm:true as an active single-package profile so the same candidate
    // selection and compatibility rules apply.
    const dependencies = {}
    const bundles = []
    for (const [name, raw] of Object.entries(policy.plugins ?? {})) {
      if (!raw || typeof raw !== 'object' || raw.globalNpm !== true) continue
      const manifest = join(GLOBAL_ROOT, name, 'package.json')
      if (!existsSync(manifest)) continue
      const installed = JSON.parse(readFileSync(manifest, 'utf8')).version
      dependencies[name] = `^${installed}`
      bundles.push(name)
    }
    profilePkg = { private: true, dependencies, dsh: { profile: { bundles } } }
  } else {
    profilePkg = JSON.parse(readFileSync(join(PROFILE, 'package.json'), 'utf8'))
  }
} catch (error) {
  out({ error: `cannot read policy/profile: ${error.message}` })
  process.exit(2)
}

/** Run npm and parse its JSON output. Prefer npm-cli.js via node (no shell quoting). */
function npmJson(args) {
  // Test-only seam: exercises registry selection without network access.
  const npmCli = process.env.DSH_PLUGIN_PLANNER_NPM_CLI || join(process.execPath, '..', 'node_modules', 'npm', 'bin', 'npm-cli.js')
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

/** Fetch a URL without cookies or other ambient credentials. */
async function httpGet(url, options = {}) {
  const target = new URL(url)
  const loopback = target.hostname === '127.0.0.1' || target.hostname === 'localhost' || target.hostname === '::1'
  if (target.protocol !== 'https:' && !(target.protocol === 'http:' && loopback)) {
    throw new Error(`update source must use https: ${url}`)
  }
  const headers = { 'User-Agent': 'dsh-launcher-plugin-updater/1', ...(options.headers ?? {}) }
  const response = await fetch(target, { redirect: 'follow', headers, signal: AbortSignal.timeout(options.timeoutMs ?? 30000) })
  if (!response.ok) throw new Error(`GET ${url} -> HTTP ${response.status}`)
  const maxBytes = options.maxBytes ?? 64 * 1024 * 1024
  const declared = Number(response.headers.get('content-length') ?? 0)
  if (declared > maxBytes) throw new Error(`response too large for ${url}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.length > maxBytes) throw new Error(`response too large for ${url}`)
  return { bytes, text: options.text === true ? bytes.toString('utf8') : null, contentType: response.headers.get('content-type') ?? '' }
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Read one regular file from an npm-style gzipped tar without unpacking it to disk. */
function readTarballFile(gzip, wanted) {
  const tar = gunzipSync(gzip, { maxOutputLength: 128 * 1024 * 1024 })
  let offset = 0
  while (offset + 512 <= tar.length) {
    const rawName = tar.subarray(offset, offset + 100).toString('utf8').replace(/\0.*$/, '')
    if (!rawName) break
    const prefix = tar.subarray(offset + 345, offset + 500).toString('utf8').replace(/\0.*$/, '')
    const name = (prefix ? `${prefix}/` : '') + rawName
    const sizeText = tar.subarray(offset + 124, offset + 136).toString('ascii').replace(/\0.*$/, '').trim()
    const size = parseInt(sizeText || '0', 8)
    if (!Number.isFinite(size) || size < 0) throw new Error(`invalid tar entry size for ${name}`)
    const type = tar[offset + 156]
    const dataStart = offset + 512
    if (name.replace(/^\.\//, '') === wanted && (type === 0 || type === 48)) {
      if (dataStart + size > tar.length) throw new Error(`truncated tar entry ${name}`)
      return tar.subarray(dataStart, dataStart + size)
    }
    offset = dataStart + Math.ceil(size / 512) * 512
  }
  throw new Error(`tarball does not contain ${wanted}`)
}

/**
 * Resolve stable GitHub releases from a trusted policy source. The legacy
 * releaseApi override (one latest object) and the releasesApi override (array)
 * let tests use a loopback server; normal installations use the public list.
 */
async function githubReleases(cfg) {
  let url
  let single = false
  if (typeof cfg.releasesApi === 'string') url = cfg.releasesApi
  else if (typeof cfg.releaseApi === 'string') { url = cfg.releaseApi; single = true }
  else url = `https://api.github.com/repos/${cfg.repository}/releases?per_page=30`
  const response = await httpGet(url, {
    text: true,
    maxBytes: single ? 1024 * 1024 : 2 * 1024 * 1024,
    headers: { Accept: 'application/vnd.github+json' },
  })
  const parsed = JSON.parse(response.text)
  const releases = single ? [parsed] : parsed
  if (!Array.isArray(releases)) throw new Error('release API did not return a release list')
  return releases.filter(release => release && typeof release.tag_name === 'string')
}

/**
 * Plan one trusted GitHub-release plugin. Artifacts are verified before their
 * embedded manifest is judged compatibility, and an integrity failure aborts
 * the plan instead of silently falling through to an older release.
 */
async function githubReleasePlan(name, cfg, installed, semver) {
  if (typeof cfg.repository !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(cfg.repository)) {
    throw new Error('policy requires repository owner/name')
  }
  if (typeof cfg.artifactUrlTemplate !== 'string' || typeof cfg.checksumUrlTemplate !== 'string') {
    throw new Error('policy requires artifactUrlTemplate and checksumUrlTemplate')
  }
  const releases = (await githubReleases(cfg))
    .filter(release => release.draft !== true && release.prerelease !== true)
    .map(release => {
      const version = release.tag_name.replace(/^v/i, '')
      return {
        version: semver.valid(version),
        release: { repository: cfg.repository, tag: release.tag_name, publishedAt: release.published_at ?? null },
      }
    })
    .filter(candidate => candidate.version && !semver.prerelease(candidate.version))
    .sort((a, b) => semver.rcompare(a.version, b.version))
  const unique = releases.filter((candidate, index) => index === 0 || !semver.eq(candidate.version, releases[index - 1].version))
  const newest = unique[0]
  if (!newest) throw new Error('release API returned no stable semver release')
  if (semver.eq(newest.version, installed)) return { name, installed, latest: newest.version, source: 'github-release', release: newest.release, status: 'up-to-date' }
  if (semver.lt(newest.version, installed)) return { name, installed, latest: newest.version, source: 'github-release', release: newest.release, status: 'ahead', detail: 'installed version is newer than the newest stable GitHub release' }

  const tried = []
  for (const candidate of unique) {
    if (!semver.gt(candidate.version, installed)) continue
    const version = candidate.version
    const artifactUrl = cfg.artifactUrlTemplate.replaceAll('{version}', encodeURIComponent(version))
    const checksumUrl = cfg.checksumUrlTemplate.replaceAll('{version}', encodeURIComponent(version))
    const checksumRes = await httpGet(checksumUrl, { text: true, maxBytes: 4096 })
    const checksum = (checksumRes.text.match(/[a-f0-9]{64}/i) ?? [null])[0]
    if (!checksum) throw new Error(`checksum file for ${version} does not contain a SHA-256 digest`)
    const artifact = await httpGet(artifactUrl, { maxBytes: 64 * 1024 * 1024 })
    const actual = sha256(artifact.bytes)
    if (actual !== checksum.toLowerCase()) throw new Error(`SHA-256 mismatch for ${version}: expected ${checksum.toLowerCase()}, got ${actual}`)
    const manifest = JSON.parse(readTarballFile(artifact.bytes, 'package/package.json').toString('utf8'))
    if (manifest.name !== name || manifest.version !== version) {
      throw new Error(`tarball manifest is ${manifest.name}@${manifest.version}, expected ${name}@${version}`)
    }
    const unmet = unmetRequirement({ engines: manifest.engines, peerDependencies: manifest.peerDependencies })
    if (unmet) {
      tried.push({ version, requirement: `${unmet.requirement}: ${unmet.range}` })
      continue
    }
    return {
      name,
      installed,
      latest: version,
      latestPublished: newest.version,
      source: 'github-release',
      installSpec: artifactUrl,
      release: { ...candidate.release, sha256: actual },
      fallback: !semver.eq(version, newest.version),
      ...(tried.length > 0 ? { triedVersions: tried } : {}),
      status: 'available',
      dshVersion: DSH_VERSION,
    }
  }
  return {
    name,
    installed,
    latest: newest.version,
    source: 'github-release',
    release: newest.release,
    status: 'incompatible',
    requirement: tried[0]?.requirement ?? 'no stable release newer than installed',
    triedVersions: tried,
    dshVersion: DSH_VERSION,
  }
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

function npmManifest(name, version) {
  const manifestRes = npmJson(['view', `${name}@${version}`, '--json'])
  if (manifestRes.error) throw new Error(manifestRes.error)
  if (!manifestRes.value || typeof manifestRes.value !== 'object') throw new Error(`npm returned no manifest for ${name}@${version}`)
  return { engines: manifestRes.value.engines, peerDependencies: manifestRes.value.peerDependencies }
}

/**
 * Pick the highest stable npm version newer than installed whose manifest
 * accepts DSH_VERSION. `@latest` is tried first; only when it is incompatible
 * do we list older stable versions, newest first, and verify their manifests.
 */
function registryPlan(name, installed, semver) {
  const latestRes = npmJson(['view', `${name}@latest`, 'version', '--json'])
  if (latestRes.error) return { name, installed, source: 'npm', status: 'error', detail: latestRes.error }
  const latestPublished = String(latestRes.value).trim().replace(/^"|"$/g, '')
  if (!semver.valid(latestPublished)) return { name, installed, latest: latestPublished, source: 'npm', status: 'error', detail: 'npm returned an invalid latest version' }
  const base = { name, installed, source: 'npm', latestPublished }
  const stableLatest = !semver.prerelease(latestPublished)
  if (stableLatest && semver.eq(latestPublished, installed)) return { ...base, latest: latestPublished, status: 'up-to-date' }
  if (stableLatest && semver.lt(latestPublished, installed)) return { ...base, latest: latestPublished, status: 'ahead', detail: 'installed version is newer than npm latest' }

  const tried = []
  const check = (version) => {
    let meta
    try { meta = npmManifest(name, version) } catch (error) {
      return { error: `cannot read npm manifest ${name}@${version}: ${error.message}` }
    }
    const unmet = unmetRequirement(meta)
    if (!unmet) return { compatible: true }
    tried.push({ version, requirement: `${unmet.requirement}: ${unmet.range}` })
    return { compatible: false }
  }

  if (stableLatest) {
    const checked = check(latestPublished)
    if (checked.error) return { ...base, status: 'error', detail: checked.error }
    if (checked.compatible) {
      return { ...base, latest: latestPublished, installSpec: `${name}@${latestPublished}`, status: 'available', dshVersion: DSH_VERSION }
    }
  }

  const versionsRes = npmJson(['view', name, 'versions', '--json'])
  if (versionsRes.error) {
    return { ...base, latest: latestPublished, status: 'error', detail: `${versionsRes.error}; no compatible fallback could be resolved` }
  }
  const versions = Array.isArray(versionsRes.value) ? versionsRes.value : [versionsRes.value]
  const fallbacks = versions
    .filter(version => typeof version === 'string' && semver.valid(version))
    .filter(version => !semver.prerelease(version))
    .filter(version => semver.gt(version, installed))
    .filter(version => !stableLatest || semver.lt(version, latestPublished))
    .sort((a, b) => semver.rcompare(a, b))
  for (const version of fallbacks) {
    const checked = check(version)
    if (checked.error) return { ...base, status: 'error', detail: checked.error }
    if (checked.compatible) {
      return { ...base, latest: version, installSpec: `${name}@${version}`, status: 'available', fallback: true, triedVersions: tried, dshVersion: DSH_VERSION }
    }
  }
  if (!stableLatest && tried.length === 0) {
    return { ...base, latest: installed, status: 'up-to-date', detail: 'npm @latest is a prerelease and no newer stable version exists' }
  }
  return {
    ...base,
    latest: tried[0]?.version ?? latestPublished,
    status: 'incompatible',
    requirement: tried[0]?.requirement ?? 'no compatible release',
    triedVersions: tried,
    dshVersion: DSH_VERSION,
  }
}

const entries = []
const bundles = profilePkg.dsh?.profile?.bundles
const hasBundleList = Array.isArray(bundles)
const policyNames = Object.keys(policy.plugins ?? {}).filter(name => !GLOBAL_NPM || policy.plugins[name]?.globalNpm === true)
const names = new Set([...Object.keys(profilePkg.dependencies ?? {}), ...policyNames])
for (const name of [...names].sort()) {
  if (name.startsWith('@deepseek-ai/')) continue
  const spec = profilePkg.dependencies?.[name]
  const configured = policy.plugins && Object.hasOwn(policy.plugins, name)
  const rawMode = policy.plugins?.[name]
  const cfg = typeof rawMode === 'string' ? { mode: rawMode } : (rawMode ?? {})
  const active = hasBundleList ? bundles.includes(name) : true
  const discovered = !configured
  if (!spec) { entries.push({ name, active: false, discovered, status: 'absent', detail: 'not a profile dependency' }); continue }
  if (configured && cfg.mode === 'manual') {
    entries.push({ name, active, discovered, status: 'skipped', reason: 'manual', detail: 'marked manual in plugin-update-policy.json' })
    continue
  }
  if (configured && cfg.mode !== 'auto') {
    entries.push({ name, active, discovered, status: 'skipped', reason: 'policy', detail: `unsupported policy mode: ${String(cfg.mode)}` })
    continue
  }
  if (!active) {
    entries.push({ name, active: false, discovered, status: 'skipped', reason: 'disabled', detail: 'not enabled in dsh.profile.bundles' })
    continue
  }

  const manifestPath = GLOBAL_NPM ? join(GLOBAL_ROOT, name, 'package.json') : join(PROFILE, 'node_modules', name, 'package.json')
  let installed = null
  try { installed = JSON.parse(readFileSync(manifestPath, 'utf8')).version ?? null } catch { installed = null }
  const registrySpec = typeof spec === 'string' && !/^(link:|file:|git|github:|https?:|workspace:|npm:)/i.test(spec) && Boolean(semver.validRange(spec))
  const explicitSource = cfg.mode === 'auto' ? (cfg.source ?? 'npm') : null
  if (!explicitSource && !registrySpec) {
    const local = /^(link:|file:)/i.test(String(spec))
    entries.push({
      name,
      active: true,
      discovered,
      installed,
      status: 'skipped',
      reason: local ? 'local-source' : 'source-policy-required',
      detail: local
        ? 'local dependency; update and adapt it in its source repository'
        : 'active non-registry dependency needs a trusted plugin-update-policy.json source',
    })
    continue
  }
  const source = explicitSource ?? 'npm'
  if (!installed && source === 'npm') installed = String(spec).replace(/^[\^~=v]/, '')
  if (!semver.valid(installed)) {
    entries.push({ name, active: true, discovered, installed, source, status: 'error', detail: 'installed version unknown (profile manifest missing or invalid)' })
    continue
  }

  if (source === 'github-release') {
    try {
      entries.push({ ...(await githubReleasePlan(name, cfg, installed, semver)), active: true, discovered })
    } catch (error) {
      entries.push({ name, installed, active: true, discovered, source, status: 'error', detail: error instanceof Error ? error.message : String(error) })
    }
    continue
  }
  if (source !== 'npm') {
    entries.push({ name, installed, active: true, discovered, source, status: 'error', detail: `unsupported update source: ${source}` })
    continue
  }
  if (!registrySpec) {
    entries.push({ name, installed, active: true, discovered, source, status: 'skipped', reason: 'not-registry', detail: `dependency spec is not a registry range: ${spec}` })
    continue
  }
  entries.push({ ...registryPlan(name, installed, semver), active: true, discovered })
}

out({ profile: GLOBAL_NPM ? 'global-npm' : PROFILE, dshVersion: DSH_VERSION, autoDiscovered: entries.filter(entry => entry.discovered).length, plugins: entries })
