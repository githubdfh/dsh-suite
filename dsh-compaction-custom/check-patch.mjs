import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'
const dshRoot = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'npm', 'node_modules', '@deepseek-ai', 'dsh')
const YAML = (await import(pathToFileURL(join(dshRoot, 'node_modules', 'yaml', 'dist', 'index.js')).href)).default
const text = readFileSync('cordis.patch.yml', 'utf8')
// Validate structure only: neutralise the Loader-only !!js tag, which no plain YAML parser knows.
const neutral = text.replace(/!!js /g, 'JS_EXPR ')
const docs = YAML.parse(neutral)
if (!Array.isArray(docs)) throw new Error('root is not an array')
// Match the current installation, not a historical list. 0.4.1-alpha.2
// removed preset-cordis; a stale hard-coded requirement would fail there.
const presetDir = join(dshRoot, 'node_modules', '@deepseek-ai', 'dsh-web-app', 'presets')
const SHIPPED = '@deepseek-ai/dsh-compaction-basic'
const REQUIRED = readdirSync(presetDir)
  .filter(name => name.endsWith('.patch.yml'))
  .map(name => name.slice(0, -'.patch.yml'.length))
  .filter(id => readFileSync(join(presetDir, `${id}.patch.yml`), 'utf8').includes(SHIPPED))
  .map(id => `preset-${id}`)
  .sort()
if (REQUIRED.length === 0) throw new Error('no shipped preset carries the compaction backend')
const entryIds = docs.map(entry => entry.id)
for (const required of REQUIRED) {
  if (!entryIds.includes(required)) throw new Error('missing override for ' + required)
}
for (const id of entryIds) {
  if (!REQUIRED.includes(id)) throw new Error('stale override for ' + id)
}
for (const entry of docs) {
  const id = entry.id
  const cfg = entry.config
  if (!id?.startsWith('preset-')) throw new Error('bad id ' + id)
  if (entry.name !== '@deepseek-ai/dsh-agent-preset') throw new Error(id + ': bad plugin name')
  if (!Array.isArray(cfg?.plugins)) throw new Error(id + ': plugins is not an array')
  const group = cfg.plugins.find(p => p.id === 'compaction')
  if (!group) throw new Error(id + ': no compaction group')
  if (!group.isolate || group.isolate.compaction !== true) throw new Error(id + ': compaction not isolated')
  const backend = group.config.find(p => p.id === 'compaction-basic')
  if (!backend) throw new Error(id + ': no compaction-basic row')
  if (backend.name !== '@local/dsh-compaction-custom') throw new Error(id + ': backend not retargeted')
  if (backend.config.thresholdRatio !== 0.5) throw new Error(id + ': threshold missing')
  if (backend.config.retainRatio !== 0.12) throw new Error(id + ': retain missing')
  if (backend.config.retainTail !== true) throw new Error(id + ': retainTail must be true for retainRatio to take effect')
  const ids = cfg.plugins.map(p => p.id)
  console.log(`${id}: plugins=${cfg.plugins.length} order=${cfg.order ?? '-'} unique=${new Set(ids).size === ids.length} group=${group.config.map(p => p.id).join('+')}`)
}
console.log('YAML OK')
