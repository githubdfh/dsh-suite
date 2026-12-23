/**
 * Layered checkpoint compaction backend.
 *
 * Extends the shipped `BasicCompactionEngine` and overrides its only supported
 * extension point, `summarize()`. Trigger policy, retention, the logged
 * bracket transaction, and tool-result pruning all stay with the shipped
 * engine. The custom summarization adds two layers of value-based budgeting
 * inside the same checkpoint:
 *
 *   - a model-written handoff organized by importance (hard requirements,
 *     distilled knowledge, state) instead of a transcript summary; and
 *   - engine-written verbatim ledgers for the two channels a model is most
 *     likely to distort: the user's own messages and loaded skill texts.
 *
 * The ledgers are deterministic extracts, so requirement wording does not
 * depend on a second-hand paraphrase. Raw tool output stays out of both.
 *
 * @module @local/dsh-compaction-custom
 */

import BasicCompactionEngine from '@deepseek-ai/dsh-compaction-basic'
import { BlockAssembler, LlmError } from '@deepseek-ai/dsh-llm'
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
} from './checkpoint.js'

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
   * Heuristic tokens of the non-system messages the summarizer is about to
   * replay. Used only to keep the verbatim ledgers proportional to the
   * shadowed span; the shipped engine still owns the authoritative shrink
   * proof.
   * @param messages - replayed system head plus shadowed-region messages.
   * @returns estimated tokens of the shadowed text.
   */
  estimateShadowedTokens(messages) {
    let tokens = 0
    for (const message of messages) {
      if (message?.role === 'system') continue
      tokens += this.ctx.tokenMeter.estimateMessage(message)
    }
    return tokens
  }

  /**
   * Read the answered-route projection registered by the shipped constructor.
   * The field is private in TypeScript only, so read it defensively: if a
   * future upstream renames it, fall back to the request header instead of
   * failing compaction.
   * @param agent - agent whose session is being summarized.
   * @returns the provider/model of the latest assistant message, or undefined.
   */
  async readAnsweredRoute(agent) {
    const handle = await this.answeredRoute
    return handle?.stateOf(agent.session) ?? undefined
  }

  /**
   * Summarize the replayed conversation region with the value-tiered
   * directive, then append the deterministic ledgers. The route and output
   * cap resolve the same way the shipped engine does: an explicitly
   * configured summary pair, then the latest answered route, then the latest
   * durable request header, then the agent options; per-target modelPolicies
   * override the global settings.
   * @param input - replayed conversation prefix (system, tools, leading messages).
   * @param agent - supplies the session history, fallback route, and session id.
   * @param signal - optional cancellation forwarded to the adapter.
   * @returns safe text summary blocks (model handoff plus ledgers) and the
   *   exact auxiliary call envelope.
   */
  async summarize(input, agent, signal) {
    const config = this.config
    const plan = resolveSummarizationPlan(config, {
      answered: await this.readAnsweredRoute(agent),
      header: agent.session.requestHeader()?.config,
      options: agent.options,
    })
    const target = plan.target
    if (target === undefined) {
      throw new Error(
        'no provider/model available for summarization: set both summarization fields, route one request, or set both AgentOptions fields',
      )
    }

    // Engine-written evidence: newest user messages and loaded skills that fit
    // a budget proportional to what this compaction is about to shadow.
    const budget = ledgerBudgetChars(this.estimateShadowedTokens(input.messages))
    const selectedUsers = selectUserMessages(userMessages(input.messages), Math.min(budget, VERBATIM_USER_CHARS))
    const selectedSkills = selectSkills(
      loadedSkills(input.messages),
      Math.min(Math.max(0, budget - selectedUsers.usedChars), VERBATIM_SKILL_CHARS),
    )
    const ledger = [
      renderUserLedger(selectedUsers),
      renderSkillLedger(selectedSkills),
    ].filter(text => text.length > 0).join('\n\n')
    const instruction = buildSummarizationInstruction({
      quotes: selectedUsers.quotes,
      skills: selectedSkills.skills.map(skill => skill.name),
    })

    const assembler = new BlockAssembler()
    const messages = [
      ...input.messages,
      Object.freeze({ role: 'user', content: Object.freeze([Object.freeze({ type: 'text', text: instruction })]) }),
    ]
    const options = {
      provider: target.provider,
      model: target.model,
      messages,
      toolHistory: agent.session.toolHistory(),
      ...input.tools === undefined ? {} : { tools: [...input.tools] },
      maxTokens: plan.maxTokens,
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
    if (ledger.length > 0) summary.push({ type: 'text', text: ledger })
    return {
      summary,
      rawOutput,
      llmStreamCall: true,
      provider: options.provider,
      model: options.model,
      maxTokens: options.maxTokens,
      ...(assembler.usage === undefined ? {} : { usage: assembler.usage }),
    }
  }
}
