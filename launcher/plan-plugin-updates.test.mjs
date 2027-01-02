/**
 * Regression tests for the github-release source in plan-plugin-updates.mjs.
 *
 * A loopback HTTP server supplies a fake release, an npm-style gzipped tar and
 * its SHA-256 so the test never needs the network. Usage: node plan-plugin-updates.test.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'

const HERE = dirname(fileURLToPath(import.meta.url))
const PLANNER = join(HERE, 'plan-plugin-updates.mjs')
const DSH_ROOT = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'npm', 'node_modules', '@deepseek-ai', 'dsh')
const root = mkdtempSync(join(tmpdir(), 'dsh-plugin-plan-test-'))

function tarHeader(name, size) {
  const header = Buffer.alloc(512)
  header.write(name, 0, 100, 'utf8')
  header.write('0000644\0', 100, 8, 'ascii')
  header.write('0000000\0', 108, 8, 'ascii')
  header.write('0000000\0', 116, 8, 'ascii')
  header.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii')
  header.write('00000000000\0', 136, 12, 'ascii')
  header.write('        ', 148, 8, 'ascii')
  header[156] = 48
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  let sum = 0
  for (const b of header) sum += b
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')
  return header
}

function tarball(manifest) {
  const data = Buffer.from(JSON.stringify(manifest))
  return gzipSync(Buffer.concat([
    tarHeader('package/package.json', data.length),
    data,
    Buffer.alloc((512 - data.length % 512) % 512),
    Buffer.alloc(1024),
  ]))
}

function makeProfile(depSpec, installedVersion) {
  const profile = join(root, 'profile')
  const installed = join(profile, 'node_modules', 'dsh-live-compact')
  mkdirSync(installed, { recursive: true })
  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    private: true,
    dependencies: { 'dsh-live-compact': depSpec },
  }))
  writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: 'dsh-live-compact', version: installedVersion }))
  return profile
}

function runPlanner(profile, policy, extraEnv = {}) {
  const policyFile = join(root, 'policy.json')
  writeFileSync(policyFile, JSON.stringify(policy))
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [PLANNER, profile, '0.4.0-alpha.2', policyFile, DSH_ROOT], { windowsHide: true, env: { ...process.env, ...extraEnv } })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    child.on('error', reject)
    child.on('close', code => resolve({ code, stdout, stderr }))
  })
}

let failures = 0
function check(label, ok, detail = '') {
  if (!ok) failures++
  console.log((ok ? 'PASS ' : 'FAIL ') + label + (detail ? ' -> ' + detail : ''))
}

const goodManifest = {
  name: 'dsh-live-compact',
  version: '1.3.2',
  engines: { dsh: '>=0.4.0-alpha.1 <=0.4.0' },
}
const goodTar = tarball(goodManifest)
const goodHash = createHash('sha256').update(goodTar).digest('hex')
const oldTar = tarball({ ...goodManifest, engines: { dsh: '^0.3.0' } })
const oldHash = createHash('sha256').update(oldTar).digest('hex')
const newerTar = tarball({ ...goodManifest, version: '1.3.3', engines: { dsh: '^0.3.0' } })
const newerHash = createHash('sha256').update(newerTar).digest('hex')

const server = createServer((req, res) => {
  const path = req.url
  const json = (value) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(value)) }
  if (path === '/releases/latest') return json({ tag_name: 'v1.3.2', draft: false, prerelease: false, published_at: '2026-12-26T00:00:00Z' })
  if (path === '/good-1.3.2.tgz') return res.end(goodTar)
  if (path === '/good-1.3.2.tgz.sha256') return res.end(goodHash + '  dsh-live-compact-1.3.2.tgz\n')
  if (path === '/bad-1.3.2.tgz') return res.end(goodTar)
  if (path === '/bad-1.3.2.tgz.sha256') return res.end('0'.repeat(64) + '\n')
  if (path === '/old-1.3.2.tgz') return res.end(oldTar)
  if (path === '/old-1.3.2.tgz.sha256') return res.end(oldHash + '\n')
  if (path === '/releases/list') return json([
    { tag_name: 'v1.3.3', draft: false, prerelease: false, published_at: '2026-12-27T00:00:00Z' },
    { tag_name: 'v1.3.2', draft: false, prerelease: false, published_at: '2026-12-26T00:00:00Z' },
  ])
  if (path === '/list-1.3.3.tgz') return res.end(newerTar)
  if (path === '/list-1.3.3.tgz.sha256') return res.end(newerHash + '\n')
  if (path === '/list-1.3.2.tgz') return res.end(goodTar)
  if (path === '/list-1.3.2.tgz.sha256') return res.end(goodHash + '\n')
  res.statusCode = 404
  res.end('not found')
})

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`
const policy = (prefix) => ({
  plugins: {
    'dsh-live-compact': {
      mode: 'auto',
      source: 'github-release',
      repository: 'fixture/dsh-live-compact',
      releaseApi: `${base}/releases/latest`,
      artifactUrlTemplate: `${base}/${prefix}-{version}.tgz`,
      checksumUrlTemplate: `${base}/${prefix}-{version}.tgz.sha256`,
    },
  },
})
const releaseListPolicy = {
  plugins: {
    'dsh-live-compact': {
      mode: 'auto',
      source: 'github-release',
      repository: 'fixture/dsh-live-compact',
      releasesApi: `${base}/releases/list`,
      artifactUrlTemplate: `${base}/list-{version}.tgz`,
      checksumUrlTemplate: `${base}/list-{version}.tgz.sha256`,
    },
  },
}

try {
  const profile = makeProfile(`${base}/good-1.3.2.tgz`, '1.3.1')
  let result = await runPlanner(profile, policy('good'))
  check('planner exits 0', result.code === 0, result.stderr.trim())
  let plan = JSON.parse(result.stdout)
  let entry = plan.plugins[0]
  check('github release is available', entry.status === 'available', JSON.stringify(entry))
  check('version comes from release tag', entry.latest === '1.3.2', entry.latest)
  check('install spec is mirror tarball URL', entry.installSpec === `${base}/good-1.3.2.tgz`, entry.installSpec)
  check('checksum recorded from verified tarball', entry.release?.sha256 === goodHash)
  check('source is github-release', entry.source === 'github-release', entry.source)

  result = await runPlanner(profile, policy('old'))
  entry = JSON.parse(result.stdout).plugins[0]
  check('candidate manifest requirements reject incompatible DSH', entry.status === 'incompatible' && entry.requirement === 'engines.dsh: ^0.3.0', JSON.stringify(entry))

  result = await runPlanner(profile, policy('bad'))
  entry = JSON.parse(result.stdout).plugins[0]
  check('checksum mismatch is an error', entry.status === 'error' && /SHA-256 mismatch/.test(entry.detail), JSON.stringify(entry))

  result = await runPlanner(profile, policy('good'))
  check('failed candidate does not change profile', JSON.parse(result.stdout).plugins[0].installed === '1.3.1')

  result = await runPlanner(profile, releaseListPolicy)
  entry = JSON.parse(result.stdout).plugins[0]
  check('github falls back to highest compatible stable release', entry.status === 'available' && entry.latest === '1.3.2' && entry.latestPublished === '1.3.3' && entry.fallback === true, JSON.stringify(entry))
  check('github records rejected newer release', entry.triedVersions?.some(item => item.version === '1.3.3') === true, JSON.stringify(entry.triedVersions))

  const fakeNpm = join(root, 'fake-npm.mjs')
  writeFileSync(fakeNpm, [
    "import { readFileSync } from 'node:fs'",
    "const fixture = JSON.parse(readFileSync(process.env.DSH_FAKE_NPM_FIXTURE, 'utf8'))",
    "const args = process.argv.slice(2)",
    "if (args[0] !== 'view') { process.stderr.write('unsupported fake npm command'); process.exit(1) }",
    "if (args[2] === 'version' || args[2] === 'versions') {",
    "  const name = args[1].replace(/@latest$/, '')",
    "  const pkg = fixture.packages[name]",
    "  if (!pkg) { process.stderr.write('unknown package ' + name); process.exit(1) }",
    "  process.stdout.write(JSON.stringify(args[2] === 'version' ? pkg.latest : pkg.versions))",
    "} else {",
    "  const at = args[1].lastIndexOf('@')",
    "  const name = args[1].slice(0, at)",
    "  const version = args[1].slice(at + 1)",
    "  const manifest = fixture.packages[name]?.manifests?.[version]",
    "  if (!manifest) { process.stderr.write('unknown manifest ' + args[1]); process.exit(1) }",
    "  process.stdout.write(JSON.stringify(manifest))",
    "}",
  ].join('\n'))
  const npmFixture = join(root, 'fake-npm.json')
  const compatible = { engines: { dsh: '^0.4.0-alpha.1' } }
  const incompatible = { engines: { dsh: '^0.3.0' } }
  writeFileSync(npmFixture, JSON.stringify({
    packages: {
      'auto-registry': { latest: '2.0.0', versions: ['1.0.0', '2.0.0'], manifests: { '2.0.0': { ...compatible, version: '2.0.0' } } },
      'fallback-registry': { latest: '2.0.0', versions: ['1.0.0', '1.5.0', '2.0.0'], manifests: { '2.0.0': { ...incompatible, version: '2.0.0' }, '1.5.0': { ...compatible, version: '1.5.0' } } },
      'manual-registry': { latest: '2.0.0', versions: ['1.0.0', '2.0.0'], manifests: { '2.0.0': compatible } },
      'disabled-registry': { latest: '2.0.0', versions: ['1.0.0', '2.0.0'], manifests: { '2.0.0': compatible } },
      'none-registry': { latest: '2.0.0', versions: ['1.0.0', '1.5.0', '2.0.0'], manifests: { '2.0.0': { ...incompatible, version: '2.0.0' }, '1.5.0': { ...incompatible, version: '1.5.0' } } },
      'prerelease-latest': { latest: '2.0.0-beta.1', versions: ['1.0.0', '1.5.0', '2.0.0-beta.1'], manifests: { '2.0.0-beta.1': { ...compatible, version: '2.0.0-beta.1' }, '1.5.0': { ...compatible, version: '1.5.0' } } },
    },
  }))
  const discoveryProfile = join(root, 'discovery-profile')
  const active = ['auto-registry', 'fallback-registry', 'manual-registry', 'none-registry', 'prerelease-latest', 'url-active', 'local-active']
  const dependencies = {}
  for (const name of [...active, 'disabled-registry']) {
    mkdirSync(join(discoveryProfile, 'node_modules', name), { recursive: true })
    writeFileSync(join(discoveryProfile, 'node_modules', name, 'package.json'), JSON.stringify({ name, version: '1.0.0' }))
    dependencies[name] = name === 'local-active' ? 'link:./local-active' : name === 'url-active' ? 'https://example.invalid/url-active-1.0.0.tgz' : '^1.0.0'
  }
  writeFileSync(join(discoveryProfile, 'package.json'), JSON.stringify({
    private: true,
    dependencies,
    dsh: { profile: { bundles: active } },
  }))
  result = await runPlanner(discoveryProfile, {
    plugins: {
      'disabled-registry': 'auto',
      'manual-registry': 'manual',
    },
  }, { DSH_PLUGIN_PLANNER_NPM_CLI: fakeNpm, DSH_FAKE_NPM_FIXTURE: npmFixture })
  check('discovery planner exits 0', result.code === 0, result.stderr.trim())
  plan = JSON.parse(result.stdout)
  const byName = Object.fromEntries(plan.plugins.map(item => [item.name, item]))
  check('active registry plugin auto-discovered without policy', byName['auto-registry']?.status === 'available' && byName['auto-registry'].discovered === true, JSON.stringify(byName['auto-registry']))
  check('newest incompatible registry falls back to compatible stable', byName['fallback-registry']?.status === 'available' && byName['fallback-registry'].latest === '1.5.0' && byName['fallback-registry'].fallback === true, JSON.stringify(byName['fallback-registry']))
  check('no compatible registry version is reported', byName['none-registry']?.status === 'incompatible', JSON.stringify(byName['none-registry']))
  check('prerelease npm @latest is skipped in favour of newest stable', byName['prerelease-latest']?.status === 'available' && byName['prerelease-latest'].latest === '1.5.0' && byName['prerelease-latest'].latestPublished === '2.0.0-beta.1', JSON.stringify(byName['prerelease-latest']))
  check('disabled plugin is not auto-updated even with auto policy', byName['disabled-registry']?.reason === 'disabled', JSON.stringify(byName['disabled-registry']))
  check('manual policy opts active plugin out', byName['manual-registry']?.reason === 'manual', JSON.stringify(byName['manual-registry']))
  check('untrusted URL plugin requires trusted source policy', byName['url-active']?.reason === 'source-policy-required', JSON.stringify(byName['url-active']))
  check('local plugin is left to its source repository', byName['local-active']?.reason === 'local-source', JSON.stringify(byName['local-active']))
  check('planner marks automatically discovered entries', plan.autoDiscovered === 6, String(plan.autoDiscovered))

  const globalRoot = join(root, 'npm-global')
  mkdirSync(join(globalRoot, 'dsh-live-compact'), { recursive: true })
  writeFileSync(join(globalRoot, 'dsh-live-compact', 'package.json'), JSON.stringify({ name: 'dsh-live-compact', version: '1.3.1' }))
  const globalPolicy = {
    plugins: {
      'dsh-live-compact': { ...policy('good').plugins['dsh-live-compact'], globalNpm: true },
    },
  }
  result = await runPlanner('--global-npm', globalPolicy, { DSH_PLUGIN_GLOBAL_ROOT: globalRoot })
  check('global planner exits 0', result.code === 0, result.stderr.trim())
  plan = JSON.parse(result.stdout)
  entry = plan.plugins[0]
  check('global policy opts the installed global copy into planning', plan.profile === 'global-npm' && entry?.name === 'dsh-live-compact' && entry.installed === '1.3.1' && entry.status === 'available' && entry.installSpec === `${base}/good-1.3.2.tgz`, JSON.stringify(entry))
  result = await runPlanner('--global-npm', policy('good'), { DSH_PLUGIN_GLOBAL_ROOT: globalRoot })
  plan = JSON.parse(result.stdout)
  check('global copy is ignored unless policy explicitly enables globalNpm', Array.isArray(plan.plugins) && plan.plugins.length === 0, JSON.stringify(plan))
} finally {
  server.close()
  rmSync(root, { recursive: true, force: true })
}

if (failures > 0) {
  console.error(`${failures} test(s) failed`)
  process.exit(1)
}
console.log('all plan-plugin-updates tests passed')
