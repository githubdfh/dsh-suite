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

function runPlanner(profile, policy) {
  const policyFile = join(root, 'policy.json')
  writeFileSync(policyFile, JSON.stringify(policy))
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [PLANNER, profile, '0.4.0-alpha.2', policyFile, DSH_ROOT], { windowsHide: true })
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
} finally {
  server.close()
  rmSync(root, { recursive: true, force: true })
}

if (failures > 0) {
  console.error(`${failures} test(s) failed`)
  process.exit(1)
}
console.log('all plan-plugin-updates tests passed')
