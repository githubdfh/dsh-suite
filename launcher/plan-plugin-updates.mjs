/**
 * Plan updates for the profile's non-official plugins.
 *
 * Reads plugin-update-policy.json. A string "auto" entry tracks npm @latest.
 * An object { mode:"auto", source:"github-release", ... } tracks the latest
 * stable GitHub release, downloads the policy-selected mirror tarball, checks
 * its SHA-256 and package.json name/version, and uses that manifest for DSH
 * compatibility. Read-only (apart from network fetches): prints one JSON object.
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
 * Resolve one stable GitHub release, verify the policy-selected tarball and its
 * SHA-256, and read the compat requirements from the tarball's own manifest.
 */
async function githubReleasePlan(name, cfg, installed, semver) {
  if (typeof cfg.repository !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(cfg.repository)) {
    throw new Error('policy requires repository owner/name')
  }
  if (typeof cfg.artifactUrlTemplate !== 'string' || typeof cfg.checksumUrlTemplate !== 'string') {
    throw new Error('policy requires artifactUrlTemplate and checksumUrlTemplate')
  }
  const releaseApi = cfg.releaseApi ?? `https://api.github.com/repos/${cfg.repository}/releases/latest`
  const releaseRes = await httpGet(releaseApi, { text: true, maxBytes: 1024 * 1024, headers: { Accept: 'application/vnd.github+json' } })
  const release = JSON.parse(releaseRes.text)
  if (!release || typeof release.tag_name !== 'string' || release.draft === true || release.prerelease === true) {
    throw new Error('release API did not return one stable release')
  }
  const rawVersion = release.tag_name.replace(/^v/i, '')
  if (!semver.valid(rawVersion)) throw new Error(`release tag is not semver: ${release.tag_name}`)
  const latest = semver.valid(rawVersion)
  const latestCore = { version: latest, release: { repository: cfg.repository, tag: release.tag_name, publishedAt: release.published_at ?? null } }
  if (semver.eq(latest, installed)) return { ...latestCore, status: 'up-to-date' }
  if (semver.lt(latest, installed)) return { ...latestCore, installed, status: 'ahead', detail: 'installed version is newer than the latest stable GitHub release' }

  const artifactUrl = cfg.artifactUrlTemplate.replaceAll('{version}', encodeURIComponent(latest))
  const checksumUrl = cfg.checksumUrlTemplate.replaceAll('{version}', encodeURIComponent(latest))
  const checksumRes = await httpGet(checksumUrl, { text: true, maxBytes: 4096 })
  const checksum = (checksumRes.text.match(/[a-f0-9]{64}/i) ?? [null])[0]
  if (!checksum) throw new Error('checksum file does not contain a SHA-256 digest')
  const artifact = await httpGet(artifactUrl, { maxBytes: 64 * 1024 * 1024 })
  const actual = sha256(artifact.bytes)
  if (actual !== checksum.toLowerCase()) throw new Error(`SHA-256 mismatch: expected ${checksum.toLowerCase()}, got ${actual}`)

  const manifest = JSON.parse(readTarballFile(artifact.bytes, 'package/package.json').toString('utf8'))
  if (manifest.name !== name || manifest.version !== latest) {
    throw new Error(`tarball manifest is ${manifest.name}@${manifest.version}, expected ${name}@${latest}`)
  }
  const meta = { engines: manifest.engines, peerDependencies: manifest.peerDependencies }
  const unmet = unmetRequirement(meta)
  const base = {
    name,
    installed,
    latest,
    source: 'github-release',
    installSpec: artifactUrl,
    release: { ...latestCore.release, sha256: actual },
  }
  if (unmet) return { ...base, status: 'incompatible', requirement: `${unmet.requirement}: ${unmet.range}`, dshVersion: DSH_VERSION }
  return { ...base, status: 'available', dshVersion: DSH_VERSION }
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
for (const [name, rawMode] of Object.entries(policy.plugins ?? {})) {
  const cfg = typeof rawMode === 'string' ? { mode: rawMode } : (rawMode ?? {})
  if (cfg.mode !== 'auto') continue
  const source = cfg.source ?? 'npm'
  const spec = profilePkg.dependencies?.[name]
  if (!spec) { entries.push({ name, status: 'absent', detail: 'not a profile dependency' }); continue }
  const manifestPath = join(PROFILE, 'node_modules', name, 'package.json')
  let installed = null
  try { installed = JSON.parse(readFileSync(manifestPath, 'utf8')).version ?? null } catch { installed = null }
  if (!installed && source === 'npm') installed = String(spec).replace(/^[\^~=v]/, '')
  if (!semver.valid(installed)) { entries.push({ name, installed, status: 'error', source, detail: 'installed version unknown (profile manifest missing or invalid)' }); continue }

  if (source === 'github-release') {
    try {
      entries.push(await githubReleasePlan(name, cfg, installed, semver))
    } catch (error) {
      entries.push({ name, installed, source, status: 'error', detail: error instanceof Error ? error.message : String(error) })
    }
    continue
  }
  if (source !== 'npm') {
    entries.push({ name, installed, source, status: 'error', detail: `unsupported update source: ${source}` })
    continue
  }
  if (/^(link:|file:|git|github:|https?:|workspace:|npm:)/i.test(String(spec)) || !semver.validRange(spec)) {
    entries.push({ name, installed, source, status: 'skipped', detail: `dependency spec is not a registry version: ${spec}` })
    continue
  }

  const latestRes = npmJson(['view', `${name}@latest`, 'version', '--json'])
  if (latestRes.error) { entries.push({ name, installed, status: 'error', detail: latestRes.error }); continue }
  const latest = String(latestRes.value).trim().replace(/^"|"$/g, '')
  if (!semver.valid(latest)) { entries.push({ name, installed, latest, status: 'error', detail: 'npm returned an invalid version' }); continue }

  if (semver.eq(latest, installed)) { entries.push({ name, installed, latest, source, status: 'up-to-date' }); continue }
  if (semver.lt(latest, installed)) { entries.push({ name, installed, latest, source, status: 'ahead', detail: 'installed version is newer than npm latest' }); continue }

  // Ask for the whole manifest: `npm view pkg engines peerDependencies --json`
  // omits the engines wrapper when a package has no engines field, which made
  // dshmarket@1.88.2 look compatible with 0.4.0 (peer range ^0.3.0-alpha.1).
  const manifestRes = npmJson(['view', `${name}@${latest}`, '--json'])
  if (manifestRes.error) { entries.push({ name, installed, latest, status: 'error', detail: manifestRes.error }); continue }
  const full = manifestRes.value && typeof manifestRes.value === 'object' ? manifestRes.value : {}
  const meta = { engines: full.engines, peerDependencies: full.peerDependencies }
  const unmet = unmetRequirement(meta)
  if (unmet) {
    entries.push({ name, installed, latest, source, status: 'incompatible', requirement: `${unmet.requirement}: ${unmet.range}`, dshVersion: DSH_VERSION })
  } else {
    entries.push({ name, installed, latest, source, installSpec: `${name}@${latest}`, status: 'available', dshVersion: DSH_VERSION })
  }
}

out({ profile: PROFILE, dshVersion: DSH_VERSION, plugins: entries })
