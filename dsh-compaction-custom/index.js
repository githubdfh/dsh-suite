/**
 * Checkpoint compaction backend with a fixed three-section summary.
 *
 * Extends the shipped `BasicCompactionEngine` and overrides its only supported
 * extension point, `summarize()`. Trigger policy, retention, the logged
 * bracket transaction, and tool-result pruning all stay with the shipped
 * engine; only the summarization request and its instruction change.
 *
 * @module @local/dsh-compaction-custom
 */

import BasicCompactionEngine from '@deepseek-ai/dsh-compaction-basic'
import { BlockAssembler, LlmError } from '@deepseek-ai/dsh-llm'

/**
 * The summarization directive, delivered as the final user message after the
 * replayed conversation so the provider's warm prefix cache is still reused.
 */
const INSTRUCTION = [
  'You are performing a CONTEXT CHECKPOINT COMPACTION. Write the handoff document that replaces the earlier conversation for the next turn.',
  '',
  'Output EXACTLY these three sections, in this order, and nothing else:',
  '',
  '## 1. 需求原文',
  "Quote the user's own words for every requirement still in force. Copy them literally, keep the user's language, and do not summarize, translate, or rephrase. Mark a requirement the user later replaced as \"已作废: <reason>\".",
  '',
  '## 2. 关键事实清单',
  'One line per fact: verified paths, commands, versions, numbers, API and config rules, decisions with their reason, and error text needed to recognize a problem again. Keep exact values. No narration, no background.',
  '',
  '## 3. 当前状态',
  '- 已完成: finished subtasks, outcome only.',
  '- 进行中: the current subtask and its next concrete step.',
  '- 下一步: what must happen next, and what blocks it.',
  '',
  'Rules:',
  '- Discard raw tool output, file dumps, logs, and intermediate reasoning. Keep only their conclusions and the values still needed to act.',
  '- Never invent. Write 未知 for anything you cannot confirm.',
  '- Keep the whole document under 1200 words.',
  '- Output only the checkpoint text; do not call any tool.',
  '- If the conversation contains an earlier <compacted-summary> block, merge the facts that are still true into these three sections instead of copying it forward.',
  '',
].join('\n')

/** Detach a route naming both provider and model; anything else is no route. */
function completeRoute(route) {
  if (route?.provider === undefined || route.provider.length === 0) return undefined
  if (route.model === undefined || route.model.length === 0) return undefined
  return { provider: route.provider, model: route.model }
}

/** Map a terminal summarization finish to its fail-closed error. */
function finishError(finish) {
  switch (finish.kind) {
    case 'error':
    case 'aborted':
      return LlmError.fromFailure(finish.failure)
    case 'max-tokens': {
      const error = new Error('summarization truncated at the token cap (incomplete checkpoint)')
      error.code = 'MAX_TOKENS'
      return error
    }
    default:
      return undefined
  }
}

/** Reject visual output and keep only text before synthesizing a user message. */
function textOnly(blocks) {
  if (blocks.some(block => block.type === 'image')) {
    throw new LlmError('compaction summary cannot contain image output', 'UNSUPPORTED_CONTENT')
  }
  return blocks.filter(block => block.type === 'text')
}

export default class CheckpointCompactionEngine extends BasicCompactionEngine {
  /**
   * Summarize the replayed conversation region with the three-section
   * directive. The route falls back the same way the shipped engine does:
   * an explicitly configured summary pair, then the latest durable request
   * header, then the agent options.
   * @param input - replayed conversation prefix (system, tools, leading messages).
   * @param agent - supplies the session history, fallback route, and session id.
   * @param signal - optional cancellation forwarded to the adapter.
   * @returns safe text summary blocks and the exact auxiliary call envelope.
   */
  async summarize(input, agent, signal) {
    const config = this.config
    const configured = config.summarizationProvider.length === 0
      ? undefined
      : { provider: config.summarizationProvider, model: config.summarizationModel }
    const target = configured
      ?? completeRoute(agent.session.requestHeader()?.config)
      ?? completeRoute(agent.options)
    if (target === undefined) {
      throw new Error(
        'no provider/model available for summarization: set both summarization fields, route one request, or set both AgentOptions fields',
      )
    }

    const assembler = new BlockAssembler()
    const messages = [
      ...input.messages,
      Object.freeze({ role: 'user', content: Object.freeze([Object.freeze({ type: 'text', text: INSTRUCTION })]) }),
    ]
    const options = {
      provider: target.provider,
      model: target.model,
      messages,
      toolHistory: agent.session.toolHistory(),
      ...input.tools === undefined ? {} : { tools: [...input.tools] },
      maxTokens: config.maxTokens,
      sessionId: agent.session.id,
      purpose: 'compaction',
      ...signal === undefined ? {} : { signal },
    }
    for await (const chunk of this.ctx.llm.stream(options)) assembler.push(chunk)

    const error = finishError(assembler.finish)
    if (error !== undefined) throw error

    const rawOutput = assembler.blocks()
    const summary = textOnly(rawOutput)
    if (!summary.some(block => block.text.trim().length > 0)) {
      throw new Error('summarization produced no text summary content')
    }
    return {
      summary,
      rawOutput,
      llmStreamCall: true,
      provider: options.provider,
      model: options.model,
      maxTokens: config.maxTokens,
      ...(assembler.usage === undefined ? {} : { usage: assembler.usage }),
    }
  }
}
