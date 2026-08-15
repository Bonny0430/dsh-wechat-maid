/**
 * WeixinBridge - implements the weixin-agent-sdk Agent interface by routing
 * every inbound WeChat message into the BOUND agent session (configurable via
 * the binding store, default 'dsh-weixin'). The same session also appears in
 * the web session list, so WeChat and the web GUI share one agent and one
 * memory for the bound session.
 *
 * Session routing:
 * - If the bound session already has a LIVE agent (the web is currently
 *   showing it), that agent is reused directly - WeChat and the web literally
 *   drive the same agent instance.
 * - Otherwise a fresh agent is resumed (persisted session) or created for the
 *   bound session id, and this bridge owns that handle.
 *
 * Agent creation composes the deployment's default preset (full tool set:
 * pwsh, web_search, read, write, ...), then installs the model selection on
 * top. Scheduled tasks are serialized so two tasks firing close together never
 * interleave their turns in the shared session.
 */

import { installModelSelection, type Agent as DshAgent, type AgentHandle, type ModelSelection } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-agent-presets'
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-workspace'
import type { Agent as WeixinAgent, ChatRequest, ChatResponse } from 'weixin-agent-sdk'
import { DEFAULT_BOUND_SESSION } from './binding-store.ts'

/**
 * Inbound WeChat message envelope broadcast on `weixin/inbound` BEFORE the
 * message is steered into the agent. A consumer (dsh-approval-wechat) that
 * recognizes the message — e.g. an approval reply like 「允许」— settles the
 * pending approval and sets `consumed = true`; the bridge then skips steering
 * the message into the session and returns immediately. This closes the
 * deadlock where the agent is mid-tool-call waiting for approval: steering
 * only queues into the inbox (never reaching the session log until the agent
 * picks it up), so a session-event listener could never see the reply.
 */
export interface WeixinInboundEnvelope {
  text: string
  /** Set to true by a consumer that handled this message (e.g. an approval reply). */
  consumed: boolean
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    'weixin/inbound'(envelope: WeixinInboundEnvelope): void
  }
}

/** Live config the bridge reads lazily (survives settings edits without reconnecting). */
export interface WeixinBridgeConfig {
  agentProvider?: string
  agentModel?: string
  replyTimeoutMs?: number
  boundSessionId?: string
}

/**
 * WeChat-originated user messages carry this source marker so the reply
 * mirror can tell "the user typed in WeChat" apart from "the user typed in
 * the web GUI" and avoid echoing a WeChat-initiated turn back to WeChat.
 */
export const WEIXIN_MESSAGE_VIA = 'weixin'
export const WEIXIN_TASK_VIA = 'weixin-task'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'weixin-user': { kind: 'user'; via: 'weixin' }
    'weixin-task': { kind: 'user'; via: 'weixin-task' }
  }
}

/** Resolve the model selection: plugin config overrides the deployment default. */
export function resolveModelSelection(config: WeixinBridgeConfig, defaults: ModelSelection): ModelSelection {
  const result: ModelSelection = {
    provider: config.agentProvider?.trim() || defaults.provider,
    model: config.agentModel?.trim() || defaults.model,
  }
  if (defaults.reasoningEffort !== undefined) result.reasoningEffort = defaults.reasoningEffort
  return result
}

/** Extract the text of one content block list. */
function textOf(content: readonly { type: string; text?: string }[]): string {
  return content.filter((block) => block.type === 'text').map((block) => block.text ?? '').join('')
}

/** Walk the events after a baseline to summarize one turn's outcome. */
export function extractTurnOutcome(events: readonly SessionEvent[], baseline: number): { ok: boolean; summary: string } {
  let ok = true
  let summary = ''
  const weixinSendCallIds = new Set<string>()
  for (let i = baseline; i < events.length; i++) {
    const event = events[i]
    if (event.type === 'assistant/message') {
      const text = textOf(event.data.message.content as { type: string; text?: string }[])
      if (text !== '') summary = text
    }
    if (event.type === 'turn/end') {
      const reason = event.data.reason
      if (reason.kind === 'error') {
        ok = false
        const failure = reason.error as { message?: string } | undefined
        summary = failure?.message ?? '执行出错'
      }
    }
    if (event.type === 'tool/call' && event.data.name === 'weixin_send') {
      weixinSendCallIds.add(event.data.callId)
    }
  }
  // A weixin_send that failed means the notification never reached the user.
  for (let i = baseline; i < events.length; i++) {
    const event = events[i]
    if (event.type !== 'tool/result') continue
    const source = event.data.message.source as { callId?: string } | undefined
    if (source?.callId === undefined || !weixinSendCallIds.has(source.callId)) continue
    const text = textOf(event.data.message.content as { type: string; text?: string }[])
    if (text.includes('发送失败')) ok = false
  }
  if (summary.length > 120) summary = summary.slice(0, 120) + '…'
  if (summary === '') summary = ok ? '完成' : '未知错误'
  return { ok, summary }
}

/** Walk backwards from the baseline to find the last non-empty assistant text. */
export function extractLatestAssistantText(events: readonly SessionEvent[], baseline: number): string {
  for (let i = events.length - 1; i >= baseline; i--) {
    const event = events[i]
    if (event.type === 'assistant/message') {
      const text = textOf(event.data.message.content as { type: string; text?: string }[])
      if (text !== '') return text
    }
  }
  return ''
}

/** The inbound-message -> bound-agent bridge. */
export class WeixinBridge implements WeixinAgent {
  private handle: AgentHandle | undefined
  private pending: Promise<DshAgent> | undefined

  constructor(
    private readonly ctx: Context,
    private readonly getConfig: () => WeixinBridgeConfig,
  ) {}

  /** The session id WeChat currently routes into. */
  boundSessionId(): string {
    return this.getConfig().boundSessionId?.trim() || DEFAULT_BOUND_SESSION
  }

  /** Resolve the workspace directory the bound session should live in. */
  private resolveCwd(): string | undefined {
    try {
      const workspace = this.ctx.workspaceRegistry.list()[0]
      if (workspace !== undefined) return workspace.path
    } catch {
      // workspaceRegistry unavailable - fall through
    }
    return process.cwd()
  }

  /**
   * Lazily create (once) and return the agent for the bound session.
   * A live agent (the web currently shows the bound session) is reused
   * directly; otherwise this bridge resumes/creates and owns the handle.
   */
  private ensureAgent(): Promise<DshAgent> {
    const boundId = SessionId(this.boundSessionId())
    const live = this.ctx.agents.get(boundId)
    if (live !== undefined) return Promise.resolve(live)
    if (this.handle !== undefined) return Promise.resolve(this.handle.agent)
    if (this.pending === undefined) {
      this.pending = (async () => {
        const defaultModel = this.ctx.agentDefaultModel
        if (defaultModel === undefined) {
          throw new Error('dsh-weixin: ctx.agentDefaultModel 服务不可用（请确认 dsh-agent-default-model 已加载）')
        }
        const selection = resolveModelSelection(this.getConfig(), defaultModel.currentSelection())
        if (!selection.provider || !selection.model) {
          throw new Error('dsh-weixin: 未找到默认模型，请先在设置里配置 agent 默认模型')
        }
        const agentOptions = {
          provider: selection.provider,
          model: selection.model,
        }
        // Compose the agent from the deployment's default preset so it carries
        // the full tool set (pwsh, web_search, read, write, ...).
        const preset = await this.ctx.agentPresets.resolve()
        const setup = async (agentCtx: Context): Promise<void> => {
          await this.ctx.agentPresets.mount(agentCtx, preset.id)
          installModelSelection(agentCtx, {
            current: selection,
            assembled: undefined,
          })
        }

        let handle: AgentHandle
        try {
          handle = await this.ctx.agents.resume({
            resumeSessionId: boundId,
            agentOptions,
            setup,
          })
        } catch {
          handle = await this.ctx.agents.create({
            sessionId: boundId,
            meta: { cwd: this.resolveCwd(), agentPreset: preset.id },
            agentOptions,
            setup,
          })
        }
        this.handle = handle
        // Wait for the freshly started agent to reach its initial idle state,
        // so the first followup below opens a clean turn boundary.
        await handle.agent.whenIdle()
        return handle.agent
      })()
    }
    return this.pending
  }

  /** Route one WeChat message through the agent and return its reply. */
  async chat(request: ChatRequest): Promise<ChatResponse> {
    // Broadcast the raw inbound message BEFORE steering: an approval answerer
    // (dsh-approval-wechat) can consume an approval reply (「允许」/「拒绝」) here
    // even while the agent is mid-tool-call waiting for the approval. Steering
    // alone cannot deliver it — steer() only queues into the agent inbox and
    // the session log (and thus session-event listeners) never sees it until
    // the agent picks it up, which is exactly what the approval is blocking on.
    const envelope: WeixinInboundEnvelope = { text: request.text, consumed: false }
    try {
      this.ctx.emit('weixin/inbound', envelope)
    } catch (error) {
      console.error('[dsh-weixin] weixin/inbound dispatch failed:', error instanceof Error ? error.message : String(error))
    }
    if (envelope.consumed) {
      // The message was an approval reply already handled out-of-band: do NOT
      // steer it into the session (it would echo as a user turn) and return
      // immediately so the monitor keeps pumping subsequent messages.
      return { text: '' }
    }
    try {
      const agent = await this.ensureAgent()
      // Steer (插话) instead of followup: while the agent is mid-turn on the
      // web, the WeChat message is consumed at the next step boundary rather
      // than queued behind the whole running turn. When idle, steering opens
      // its own turn exactly like a followup.
      agent.steer(createUserMessage({
        content: [{ type: 'text', text: request.text }],
        source: { kind: 'user', via: WEIXIN_MESSAGE_VIA },
      }))
      // Do NOT awaitIdle here. The SDK monitor dispatches inbound messages
      // SERIALLY (processOneMessage awaits agent.chat()), so blocking on the
      // agent's full turn would stall every later WeChat message — including
      // an approval reply the user sends while the agent is mid-tool-call
      // waiting for that very approval. That stall is what made the approval
      // flow deadlock despite the weixin/inbound consumer: the reply never
      // even reached chat(). Return immediately and let the reply mirror
      // deliver the agent's final answer back to WeChat.
      return { text: '' }
    } catch (error) {
      return { text: '处理消息失败：' + (error instanceof Error ? error.message : String(error)) }
    }
  }

  /** Eagerly create the bound agent (best-effort) so scheduled tasks can fire even before the first WeChat message. */
  start(): void {
    void this.ensureAgent().catch((error) => {
      console.error('[dsh-weixin] eager agent creation failed:', error instanceof Error ? error.message : String(error))
    })
  }

  /** Drive the bound agent with a scheduled-task prompt, serialized so tasks never interleave. */
  async runPrompt(prompt: string): Promise<{ ok: boolean; summary: string }> {
    const run = this.taskChain.then(() => this.doRunPrompt(prompt))
    this.taskChain = run.catch(() => {})
    return run
  }

  private taskChain: Promise<unknown> = Promise.resolve()

  private async doRunPrompt(prompt: string): Promise<{ ok: boolean; summary: string }> {
    const agent = await this.ensureAgent()
    const baseline = agent.session.seq
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: prompt }],
      source: { kind: 'user', via: WEIXIN_TASK_VIA },
    }))
    await this.awaitIdle(agent)
    return extractTurnOutcome(agent.session.events, baseline)
  }

  /** Await agent quiescence with a bounded fallback so a stuck turn cannot hang a reply forever. */
  private async awaitIdle(agent: DshAgent): Promise<void> {
    const timeoutMs = this.getConfig().replyTimeoutMs ?? 300000
    await Promise.race([
      agent.whenIdle(),
      new Promise<void>((resolve) => { setTimeout(resolve, timeoutMs) }),
    ])
  }

  /**
   * Drop the owned handle so the NEXT ensureAgent re-resolves the bound
   * session (used after a binding switch: the old handle is only disposed if
   * it is still this bridge's own creation and no longer live).
   */
  async rebind(): Promise<void> {
    const oldHandle = this.handle
    this.handle = undefined
    this.pending = undefined
    if (oldHandle !== undefined) {
      const stillLive = this.ctx.agents.get(oldHandle.agent.id)
      // Only dispose when we are still the sole owner (the live registry
      // entry is exactly our agent). If the web took it over, leave it live.
      if (stillLive === oldHandle.agent) {
        try {
          await oldHandle.dispose()
        } catch (error) {
          console.error('[dsh-weixin] rebind dispose failed:', error instanceof Error ? error.message : String(error))
        }
      }
    }
  }

  /** Dispose the owned agent on plugin unload. */
  async dispose(): Promise<void> {
    const handle = this.handle
    this.handle = undefined
    this.pending = undefined
    if (handle !== undefined) {
      await handle.dispose().catch(() => {})
    }
  }
}
