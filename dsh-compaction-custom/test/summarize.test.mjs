import test from 'node:test'
import assert from 'node:assert/strict'
import CheckpointCompactionEngine from '../index.js'

function estimateMessage(message) {
  return Math.ceil(JSON.stringify(message.content).length / 4) + 4
}

function streamOf(value) {
  const calls = []
  const stream = options => (async function* () {
    calls.push(options)
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: value }
    yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
  return { stream, calls }
}

function makeEngine({ config = {}, answered = null, stream }) {
  const engine = Object.create(CheckpointCompactionEngine.prototype)
  engine.config = {
    thresholdRatio: 0.5,
    headroomTokens: 65536,
    retainRatio: 0.12,
    summarizationProvider: '',
    summarizationModel: '',
    maxTokens: 65536,
    minSummaryTokens: 16384,
    retainTail: true,
    quoteRatio: 0.16,
    quoteTokens: 32768,
    quoteBeforeSummary: false,
    includeFailedToolCalls: false,
    maxSummaryOmissions: 3,
    maxPressureFailures: 3,
    maxOverflowRetries: 1,
    modelPolicies: [],
    auto: true,
    ...config,
  }
  engine.ctx = { llm: { stream }, tokenMeter: { estimateMessage } }
  engine.answeredRoute = Promise.resolve({ stateOf: () => answered })
  return engine
}

function makeAgent({ header, options = { provider: 'opt', model: 'opt-model' } } = {}) {
  return {
    options,
    session: {
      id: 'session-1',
      toolHistory: () => ['some-history'],
      requestHeader: () => header === undefined ? undefined : { config: header },
    },
  }
}

const userMessage = '要求：最终只保留这句话的原意，不要改写我。'
const skillBody = '<skill_content name="demo-skill">必须慢慢来</skill_content>'

function messages() {
  return [
    { role: 'system', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 'system head' }] },
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: userMessage }] },
    { role: 'user', source: { kind: 'time-context' }, content: [{ type: 'text', text: 'injected time' }] },
    {
      role: 'assistant',
      source: { kind: 'model' },
      content: [{ type: 'tool-call', id: 'call-1', name: 'skill', arguments: '{"name":"demo-skill"}' }],
    },
    {
      role: 'tool',
      source: { kind: 'tool', callId: 'call-1' },
      toolCallId: 'call-1',
      content: [{ type: 'text', text: skillBody }],
    },
    {
      role: 'assistant',
      source: { kind: 'model' },
      content: [{ type: 'text', text: 'x'.repeat(4000) }],
    },
  ]
}

test('summarize appends verbatim user and skill ledgers and honours route policies', async () => {
  const modelText = '## 1. 需求原文\n- [U1] 要求：最终只保留这句话的原意，不要改写我。'
  const { stream, calls } = streamOf(modelText)
  const engine = makeEngine({
    answered: { provider: 'answered', model: 'am' },
    config: {
      modelPolicies: [{
        provider: 'answered',
        model: 'am',
        maxTokens: 4096,
        summarizationProvider: 'summary-provider',
        summarizationModel: 'summary-model',
      }],
    },
    stream,
  })

  const result = await engine.summarize({ messages: messages() }, makeAgent())

  assert.equal(calls.length, 1)
  assert.equal(calls[0].provider, 'summary-provider')
  assert.equal(calls[0].model, 'summary-model')
  assert.equal(calls[0].maxTokens, 4096)
  assert.equal(calls[0].purpose, 'compaction')
  assert.equal(calls[0].sessionId, 'session-1')
  assert.deepEqual(calls[0].toolHistory, ['some-history'])

  const instruction = calls[0].messages.at(-1).content[0].text
  assert.match(instruction, /\[U1\]\n要求：最终只保留这句话的原意/)
  assert.match(instruction, /demo-skill/)
  assert.ok(instruction.includes('## 1. 需求原文'))

  assert.equal(result.summary.length, 2)
  assert.equal(result.summary[0].text, modelText)
  assert.match(result.summary[1].text, /\[U1\]/)
  assert.ok(result.summary[1].text.includes(userMessage))
  assert.match(result.summary[1].text, /\[SKILL demo-skill\]/)
  assert.ok(result.summary[1].text.includes(skillBody))
  assert.equal(result.rawOutput.length, 1)
  assert.equal(result.rawOutput[0].text, modelText)
  assert.equal(result.llmStreamCall, true)
  assert.equal(result.provider, 'summary-provider')
  assert.equal(result.model, 'summary-model')
  assert.equal(result.maxTokens, 4096)
  assert.deepEqual(result.usage, { inputTokens: 10, outputTokens: 5, totalTokens: 15 })
})

test('summarize omits the ledger when the shadowed span cannot pay for it', async () => {
  const { stream, calls } = streamOf('## 1. 需求原文\n短摘要')
  const engine = makeEngine({ answered: { provider: 'p', model: 'm' }, stream })
  const shortInput = {
    messages: [
      { role: 'system', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 'system head' }] },
      { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: userMessage }] },
    ],
  }
  const result = await engine.summarize(shortInput, makeAgent())
  assert.equal(result.summary.length, 1)
  assert.match(calls[0].messages.at(-1).content[0].text, /## 1\. 需求原文/)
  assert.ok(!calls[0].messages.at(-1).content[0].text.includes('USER-MESSAGE APPENDIX'))
})

test('summarize falls back to the request header when the answered-route handle is absent', async () => {
  const { stream, calls } = streamOf('ok')
  const engine = makeEngine({ stream })
  engine.answeredRoute = undefined
  await engine.summarize(
    { messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] }] },
    makeAgent({ header: { provider: 'header-provider', model: 'header-model' } }),
  )
  assert.equal(calls[0].provider, 'header-provider')
  assert.equal(calls[0].model, 'header-model')
})

test('summarize fails clearly when no route at all is available', async () => {
  const { stream } = streamOf('ok')
  const engine = makeEngine({ stream })
  await assert.rejects(
    engine.summarize(
      { messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] }] },
      makeAgent({ options: {} }),
    ),
    /no provider\/model available for summarization/,
  )
})

test('summarize fails closed on a truncated summary', async () => {
  const stream = () => (async function* () {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'partial' }
    yield { type: 'finish', reason: { kind: 'max-tokens' } }
  })()
  const engine = makeEngine({ answered: { provider: 'p', model: 'm' }, stream })
  await assert.rejects(
    engine.summarize(
      { messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] }] },
      makeAgent(),
    ),
    error => error.code === 'MAX_TOKENS',
  )
})
