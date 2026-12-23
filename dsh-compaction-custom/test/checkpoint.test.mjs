import test from 'node:test'
import assert from 'node:assert/strict'
import {
  VERBATIM_SKILL_CHARS,
  VERBATIM_USER_CHARS,
  buildSummarizationInstruction,
  ledgerBudgetChars,
  loadedSkills,
  renderSkillLedger,
  renderUserLedger,
  resolveSummarizationPlan,
  selectSkills,
  selectUserMessages,
  userMessages,
} from '../checkpoint.js'

const text = value => [{ type: 'text', text: value }]

test('userMessages keeps only real user-authored messages', () => {
  const messages = [
    { role: 'system', source: { kind: 'system-prompt' }, content: text('sys') },
    { role: 'user', source: { kind: 'time-context' }, content: text('time') },
    { role: 'user', source: { kind: 'user' }, content: text('  第一条要求  ') },
    { role: 'user', source: { kind: 'compact-checkpoint' }, content: text('old summary') },
    { role: 'assistant', source: { kind: 'model' }, content: text('answer') },
    { role: 'user', source: { kind: 'user' }, content: [...text('多块'), ...text('第二条')] },
    { role: 'user', source: { kind: 'user' }, content: text('   ') },
  ]
  assert.deepEqual(userMessages(messages), ['第一条要求', '多块\n第二条'])
})

test('selectUserMessages fills the budget from the newest message backwards', () => {
  const texts = ['a'.repeat(60), 'b'.repeat(60), 'c'.repeat(20)]
  const selected = selectUserMessages(texts, 85)
  assert.deepEqual(selected.quotes, ['b'.repeat(60), 'c'.repeat(20)])
  assert.equal(selected.omitted, 1)
  assert.equal(selected.usedChars, 80)

  assert.deepEqual(selectUserMessages(texts, 0), { quotes: [], omitted: 3, usedChars: 0 })
  assert.deepEqual(selectUserMessages([], 100), { quotes: [], omitted: 0, usedChars: 0 })
})

test('ledgerBudgetChars caps the ledger and scales with the shadowed tokens', () => {
  assert.equal(ledgerBudgetChars(0), 0)
  assert.equal(ledgerBudgetChars(-5), 0)
  assert.equal(ledgerBudgetChars(1000), 400)
  assert.equal(ledgerBudgetChars(1_000_000), VERBATIM_USER_CHARS + VERBATIM_SKILL_CHARS)
})

test('renderUserLedger quotes verbatim, numbers items and widens the fence', () => {
  const quoted = '需求 with a fence:\n```\ninside\n```\n结束'
  const ledger = renderUserLedger({ quotes: [quoted], omitted: 2, usedChars: quoted.length })
  assert.match(ledger, /\[U1\]/)
  assert.ok(ledger.includes(quoted), 'quoted text must appear byte-for-byte')
  assert.ok(ledger.includes('````text\n'), 'fence must be longer than any run inside the quote')
  assert.match(ledger, /另有 2 条/)
  assert.equal(renderUserLedger({ quotes: [], omitted: 0, usedChars: 0 }), '')
})

test('loadedSkills maps skill tool results by call id and keeps the latest load', () => {
  const call = (id, name) => ({
    role: 'assistant',
    source: { kind: 'model' },
    content: [{ type: 'tool-call', id, name: 'skill', arguments: JSON.stringify({ name }) }],
  })
  const result = (id, value) => ({
    role: 'tool',
    source: { kind: 'tool', callId: id },
    toolCallId: id,
    content: text(value),
  })
  const messages = [
    call('c1', 'alpha'),
    result('c1', 'alpha old body'),
    { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'tool-call', id: 'other', name: 'read', arguments: '{}' }] },
    result('other', 'not a skill'),
    call('c2', 'alpha'),
    result('c2', 'alpha new body'),
    call('c3', 'beta'),
    result('c3', 'beta body'),
  ]
  assert.deepEqual(loadedSkills(messages), [
    { name: 'alpha', text: 'alpha new body' },
    { name: 'beta', text: 'beta body' },
  ])
  assert.deepEqual(loadedSkills([{ role: 'assistant', content: [] }]), [])
})

test('selectSkills and renderSkillLedger stay inside their budget', () => {
  const skills = [
    { name: 'old', text: 'o'.repeat(100) },
    { name: 'new', text: 'n'.repeat(40) },
  ]
  const selected = selectSkills(skills, 50)
  assert.deepEqual(selected.skills, [{ name: 'new', text: 'n'.repeat(40) }])
  assert.equal(selected.omitted, 1)
  assert.equal(selected.usedChars, 40)

  const ledger = renderSkillLedger(selected)
  assert.match(ledger, /\[SKILL new\]/)
  assert.ok(ledger.includes('n'.repeat(40)))
  assert.match(ledger, /另有 1 个/)
  assert.equal(renderSkillLedger({ skills: [], omitted: 0, usedChars: 0 }), '')
})

test('instruction states value tiers, sections and citations', () => {
  const instruction = buildSummarizationInstruction({ quotes: ['用户原话'], skills: ['demo-skill'] })
  for (const heading of ['## 1. 需求原文', '## 2. 关键事实清单', '## 3. 当前状态']) {
    assert.ok(instruction.includes(heading), `missing ${heading}`)
  }
  assert.match(instruction, /\[U1\]\n用户原话/)
  assert.match(instruction, /demo-skill/)
  assert.match(instruction, /P0 HARD REQUIREMENTS/)
  assert.match(instruction, /已作废/)
  assert.match(instruction, /1000|1200/)
  assert.match(instruction, /<compacted-summary>/)

  const plain = buildSummarizationInstruction()
  assert.ok(!plain.includes('USER-MESSAGE APPENDIX'))
  assert.ok(plain.includes('## 1. 需求原文'))
})

test('resolveSummarizationPlan follows the shipped route preference and modelPolicies', () => {
  const base = {
    summarizationProvider: '',
    summarizationModel: '',
    maxTokens: 1000,
    modelPolicies: [],
  }
  const headerRoute = { provider: 'h', model: 'hm' }
  const optionRoute = { provider: 'o', model: 'om' }
  const answeredRoute = { provider: 'a', model: 'am' }

  assert.deepEqual(resolveSummarizationPlan(base, { header: headerRoute, options: optionRoute }), {
    target: headerRoute,
    maxTokens: 1000,
  })
  assert.deepEqual(resolveSummarizationPlan(base, { options: optionRoute }), {
    target: optionRoute,
    maxTokens: 1000,
  })
  assert.deepEqual(resolveSummarizationPlan(base, {}), { target: undefined, maxTokens: 1000 })

  const config = {
    ...base,
    summarizationProvider: 'configured-provider',
    summarizationModel: 'configured-model',
    modelPolicies: [{
      provider: 'a',
      model: 'am',
      summarizationProvider: 'policy-provider',
      summarizationModel: 'policy-model',
      maxTokens: 4321,
    }],
  }
  assert.deepEqual(resolveSummarizationPlan(config, { answered: answeredRoute, header: headerRoute }), {
    target: { provider: 'policy-provider', model: 'policy-model' },
    maxTokens: 4321,
  })
  // Mis-shaped routes are not routes.
  assert.deepEqual(resolveSummarizationPlan(base, {
    answered: null,
    header: { provider: '', model: 'x' },
    options: { provider: 'x' },
  }), { target: undefined, maxTokens: 1000 })
})
