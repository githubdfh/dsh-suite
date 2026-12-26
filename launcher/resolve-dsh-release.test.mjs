/**
 * Regression tests for the dynamic DSH target selector.
 *
 * The real 2026-12-26 registry state is the key case: npm `latest` is
 * 0.3.0-rc.4 and `next` is 0.3.0-rc.5, while the overall newest published
 * version is 0.4.0-alpha.1 under `alpha`. The selector must not confuse the
 * npm `latest` tag with "highest version".
 *
 * Usage: node resolve-dsh-release.test.mjs
 */

import { join } from 'node:path'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { selectRelease, CHANNELS } from './resolve-dsh-release.mjs'

const DSH_ROOT = join(
  process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'),
  'npm', 'node_modules', '@deepseek-ai', 'dsh'
)
const semver = (await import(pathToFileURL(join(DSH_ROOT, 'node_modules', 'semver', 'index.js')).href)).default

let failures = 0
let checks = 0
function check(label, fn, wanted) {
  checks += 1
  let actual
  try { actual = fn() } catch (error) { actual = 'THREW: ' + error.message }
  const ok = JSON.stringify(actual) === JSON.stringify(wanted)
  if (!ok) failures += 1
  console.log((ok ? 'PASS ' : 'FAIL ') + label + ' -> ' + JSON.stringify(actual) +
    (ok ? '' : ' (expected ' + JSON.stringify(wanted) + ')'))
}
function throws(label, fn) {
  checks += 1
  let threw = false
  try { fn() } catch { threw = true }
  if (!threw) failures += 1
  console.log((threw ? 'PASS ' : 'FAIL ') + label + (threw ? '' : ' -> did not throw'))
}

console.log('channels=' + CHANNELS.join(','))

const currentTags = { alpha: '0.4.0-alpha.1', latest: '0.3.0-rc.4', next: '0.3.0-rc.5' }
check('newest follows highest dist-tag, not latest/next', () =>
  selectRelease({ channel: 'newest', distTags: currentTags, semver }),
{ target: '0.4.0-alpha.1', matchedTags: ['alpha'], selection: 'highest-semver-dist-tag' })

check('a final release outranks its rc under another tag', () =>
  selectRelease({ channel: 'newest', distTags: { latest: '1.0.0', next: '1.0.0-rc.9' }, semver }),
{ target: '1.0.0', matchedTags: ['latest'], selection: 'highest-semver-dist-tag' })

check('numeric prerelease identifiers compare numerically', () =>
  selectRelease({ channel: 'newest', distTags: { alpha: '1.0.0-alpha.10', next: '1.0.0-alpha.2' }, semver }),
{ target: '1.0.0-alpha.10', matchedTags: ['alpha'], selection: 'highest-semver-dist-tag' })

check('a future / unknown tag name is still eligible', () =>
  selectRelease({ channel: 'newest', distTags: { latest: '1.9.9', nightly: '2.0.0-beta.1' }, semver }),
{ target: '2.0.0-beta.1', matchedTags: ['nightly'], selection: 'highest-semver-dist-tag' })

check('all tags pointing at the winning version are reported', () =>
  selectRelease({ channel: 'newest', distTags: { bc: '1.2.3', aa: '1.2.3', old: '1.2.2' }, semver }),
{ target: '1.2.3', matchedTags: ['aa', 'bc'], selection: 'highest-semver-dist-tag' })

check('invalid tag values are ignored', () =>
  selectRelease({ channel: 'newest', distTags: { broken: 'not-semver', good: '0.4.0-alpha.1' }, semver }),
{ target: '0.4.0-alpha.1', matchedTags: ['good'], selection: 'highest-semver-dist-tag' })

check('newest falls back to versions when no tag is valid', () =>
  selectRelease({ channel: 'newest', distTags: { broken: 'x' }, versions: ['0.2.0', '0.10.0', '0.9.9', '0.10.0-beta.1'], semver }),
{ target: '0.10.0', matchedTags: [], selection: 'highest-semver-versions-fallback' })

check('dist-tags are authoritative when usable', () =>
  selectRelease({ channel: 'newest', distTags: { latest: '1.0.0', next: '1.1.0-rc.1' }, versions: ['1.0.0', '1.1.0-rc.1', '9.9.9'], semver }),
{ target: '1.1.0-rc.1', matchedTags: ['next'], selection: 'highest-semver-dist-tag' })

check('fixed next tag stays available', () =>
  selectRelease({ channel: 'next', distTags: currentTags, semver }),
{ target: '0.3.0-rc.5', matchedTags: ['next'], selection: 'named-dist-tag' })
check('fixed alpha tag stays available', () =>
  selectRelease({ channel: 'alpha', distTags: currentTags, semver }),
{ target: '0.4.0-alpha.1', matchedTags: ['alpha'], selection: 'named-dist-tag' })
check('fixed latest tag remains distinct', () =>
  selectRelease({ channel: 'latest', distTags: currentTags, semver }),
{ target: '0.3.0-rc.4', matchedTags: ['latest'], selection: 'named-dist-tag' })

throws('missing fixed tag throws', () => selectRelease({ channel: 'next', distTags: { latest: '1.0.0' }, semver }))
throws('invalid fixed tag throws', () => selectRelease({ channel: 'alpha', distTags: { alpha: '' }, semver }))
throws('empty newest set throws', () => selectRelease({ channel: 'newest', distTags: {}, versions: [], semver }))
throws('unknown channel throws', () => selectRelease({ channel: 'beta', distTags: currentTags, semver }))

if (failures > 0) {
  console.error(`resolve-dsh-release tests: ${failures} of ${checks} failed`)
  process.exit(1)
}
console.log(`resolve-dsh-release tests: ${checks} passed`)
