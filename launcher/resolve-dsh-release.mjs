/**
 * Resolve which @deepseek-ai/dsh version the updater should target.
 *
 * `newest` is a dynamic selector: it takes the highest semver among every
 * *currently published dist-tag*, including prereleases such as alpha/beta/rc
 * and including tag names added in the future. It deliberately does NOT mean
 * npm's `latest` tag (which can lag) or `next` (which can lag alpha).
 *
 * Fixed tags remain available for deliberate channel pinning: latest, next,
 * alpha. If no usable dist-tag exists, `newest` falls back to the highest
 * valid version in the published `versions` list.
 *
 * Read-only: asks npm for metadata, never installs or changes DSH.
 *
 * Usage: node resolve-dsh-release.mjs [--channel newest|latest|next|alpha]
 *                                      [--dsh-root <dir>] [--json]
 *
 * Output is JSON: { channel, target, matchedTags, selection, distTags,
 * versionCount, enginesNode, nodeVersion, nodeSatisfies }. Exit 2 on error.
 */

import { existsSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const CHANNELS = ['newest', 'latest', 'next', 'alpha']

const DEFAULT_DSH_ROOT = join(
  process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'),
  'npm', 'node_modules', '@deepseek-ai', 'dsh'
)

/**
 * Pure selection logic (exported for tests).
 * @param {{ channel?: string, distTags?: Record<string, string>, versions?: string[], semver: any }} input
 */
export function selectRelease({ channel = 'newest', distTags = {}, versions = [], semver }) {
  if (!CHANNELS.includes(channel)) throw new Error(`unsupported channel: ${channel}`)
  if (!semver?.valid || !semver?.rcompare) throw new Error('semver module is missing valid()/rcompare()')

  const tags = distTags && typeof distTags === 'object' && !Array.isArray(distTags) ? distTags : {}

  if (channel !== 'newest') {
    const raw = tags[channel]
    const target = typeof raw === 'string' ? semver.valid(raw) : null
    if (!target) throw new Error(`dist-tag ${channel} is missing or not a valid semver version`)
    return { target, matchedTags: [channel], selection: 'named-dist-tag' }
  }

  const fromTags = []
  for (const [tag, raw] of Object.entries(tags)) {
    if (typeof raw !== 'string') continue
    const version = semver.valid(raw)
    if (version) fromTags.push({ tag, version })
  }

  let candidates = fromTags
  let selection = 'highest-semver-dist-tag'
  if (candidates.length === 0) {
    const list = Array.isArray(versions) ? versions : []
    candidates = list
      .filter(raw => typeof raw === 'string')
      .map(raw => ({ tag: null, version: semver.valid(raw) }))
      .filter(item => item.version)
    selection = 'highest-semver-versions-fallback'
  }
  if (candidates.length === 0) throw new Error('no valid published dist-tag or version was found')

  candidates.sort((a, b) => {
    const byVersion = semver.rcompare(a.version, b.version)
    if (byVersion !== 0) return byVersion
    return String(a.tag ?? '').localeCompare(String(b.tag ?? ''))
  })
  const target = candidates[0].version
  const matchedTags = [...new Set(candidates
    .filter(item => item.tag && item.version === target)
    .map(item => item.tag))].sort()
  return { target, matchedTags, selection }
}

function npmJson(args) {
  // Prefer the npm CLI shipped beside this node: no shell quoting and no .cmd
  // shim. Keep the fallback used by plan-plugin-updates.mjs for other layouts.
  const npmCli = join(process.execPath, '..', 'node_modules', 'npm', 'bin', 'npm-cli.js')
  const r = existsSync(npmCli)
    ? spawnSync(process.execPath, [npmCli, ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
    : spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, {
      encoding: 'utf8', windowsHide: true, shell: process.platform === 'win32', maxBuffer: 16 * 1024 * 1024
    })
  if (r.error) throw new Error(`cannot run npm: ${r.error.message}`)
  if (r.status !== 0) {
    const detail = ((r.stderr || '') + ' ' + (r.stdout || '')).replace(/\s+/g, ' ').trim().slice(0, 400)
    throw new Error(`npm ${args.join(' ')} exit ${r.status}: ${detail}`)
  }
  const text = (r.stdout || '').trim()
  if (!text) throw new Error(`npm ${args.join(' ')} returned nothing`)
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`npm ${args.join(' ')} did not return JSON`)
  }
}

function parseArgs(argv) {
  const options = { channel: 'newest', dshRoot: DEFAULT_DSH_ROOT }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') return { help: true }
    if (arg === '--json') continue // output is always JSON; accepted for readable commands
    if (arg === '--channel' || arg === '--dsh-root') {
      const value = argv[i + 1]
      if (!value) throw new Error(`${arg} requires a value`)
      if (arg === '--channel') options.channel = value
      else options.dshRoot = value
      i += 1
      continue
    }
    throw new Error(`unknown argument: ${arg}`)
  }
  return options
}

function usage() {
  return [
    'Usage: node resolve-dsh-release.mjs [--channel newest|latest|next|alpha]',
    '                                      [--dsh-root <dir>] [--json]',
    '',
    'newest = highest semver among all current npm dist-tags (prereleases included).'
  ].join('\n')
}

async function main() {
  try {
    const options = parseArgs(process.argv.slice(2))
    if (options.help) {
      process.stdout.write(usage() + '\n')
      return
    }
    if (!CHANNELS.includes(options.channel)) throw new Error(`unsupported channel: ${options.channel}`)

    let semver
    try {
      semver = (await import(pathToFileURL(join(options.dshRoot, 'node_modules', 'semver', 'index.js')).href)).default
    } catch (error) {
      throw new Error(`semver not loadable from the DSH install: ${error.message}`)
    }

    // One npm view returns the full active version menu. Dist-tags are the
    // authoritative set of currently promoted releases, including tags we
    // do not know about yet.
    const meta = npmJson(['view', '@deepseek-ai/dsh', 'versions', 'dist-tags', '--json'])
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
      throw new Error('npm view returned an unexpected shape for versions/dist-tags')
    }
    const distTags = meta['dist-tags'] && typeof meta['dist-tags'] === 'object' ? meta['dist-tags'] : {}
    const versions = Array.isArray(meta.versions) ? meta.versions : meta.versions ? [meta.versions] : []
    const chosen = selectRelease({ channel: options.channel, distTags, versions, semver })

    let enginesNode = null
    try {
      const detail = npmJson(['view', `@deepseek-ai/dsh@${chosen.target}`, 'engines', '--json'])
      if (detail && typeof detail === 'object' && !Array.isArray(detail) && typeof detail.node === 'string') {
        enginesNode = detail.node
      }
    } catch (error) {
      // The version itself is still actionable; Node's engines metadata is a
      // best-effort extra guard. Record the failure explicitly instead of
      // silently claiming the engine is fine.
      enginesNode = null
      chosen.engineLookupError = error.message
    }

    let nodeSatisfies = null
    if (enginesNode) {
      try {
        nodeSatisfies = semver.satisfies(process.version, enginesNode, { includePrerelease: true })
      } catch (error) {
        nodeSatisfies = false
        chosen.engineCheckError = error.message
      }
    }

    const result = {
      channel: options.channel,
      target: chosen.target,
      matchedTags: chosen.matchedTags,
      selection: chosen.selection,
      distTags,
      versionCount: versions.length,
      enginesNode,
      nodeVersion: process.version,
      nodeSatisfies,
      ...(chosen.engineLookupError ? { engineLookupError: chosen.engineLookupError } : {}),
      ...(chosen.engineCheckError ? { engineCheckError: chosen.engineCheckError } : {})
    }
    process.stdout.write(JSON.stringify(result, null, 2) + '\n')
  } catch (error) {
    process.stdout.write(JSON.stringify({ error: error.message || String(error) }, null, 2) + '\n')
    process.exitCode = 2
  }
}

// The launcher is normally invoked through the %LOCALAPPDATA% junction while
// import.meta.url may carry the physical monorepo path. Compare real paths so
// CLI mode still runs through either spelling.
let invokedPath = ''
let modulePath = ''
try { invokedPath = process.argv[1] ? realpathSync(resolve(process.argv[1])).toLowerCase() : '' } catch {}
try { modulePath = realpathSync(fileURLToPath(import.meta.url)).toLowerCase() } catch {}
const isCli = invokedPath && invokedPath === modulePath
if (isCli) await main()
