/**
 * ReplyMirror - mirrors the BOUND session's conversation back to WeChat.
 *
 * "1:1 sync" semantics: the bound session is the session currently open in
 * the web GUI. Everything the user and the agent exchange there is mirrored
 * to WeChat:
 * - Web-originated user messages are pushed to WeChat immediately.
 * - The agent's final reply of each completed turn is pushed once, at
 *   turn/end. Intermediate tool chatter is never pushed.
 *
 * Echo avoidance: turns initiated FROM WeChat (user message source carries
 * via='weixin') are not mirrored - the SDK's chat() already returned the
 * reply to WeChat directly, and the user already sees their own message
 * there, so mirroring would duplicate it. Turns initiated by scheduled
 * tasks (via='weixin-task') are also skipped - those tasks call weixin_send
 * themselves to report.
 *
 * System-injected user messages are never mirrored: the harness injects
 * AGENTS.md instructions, the system-prompt snapshot, the skill catalog,
 * and compaction checkpoints (source kind='plugin', plugin='compact') as
 * user/message events, but none of those are something the user typed on
 * the web side. Only messages with source.kind === 'user' count as real
 * user input worth mirroring.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import { WEIXIN_MESSAGE_VIA, WEIXIN_TASK_VIA } from './bridge.ts'
import type { WeixinEngine } from './engine.ts'

/** Text of one content block list. */
function textOf(content: readonly { type: string; text?: string }[]): string {
  return content.filter((block) => block.type === 'text').map((block) => block.text ?? '').join('')
}

/** Whether a user message's source marks it as WeChat-initiated. */
function isWeixinInitiated(event: SessionEvent): boolean {
  if (event.type !== 'user/message') return false
  const source = event.data.source as { via?: string } | undefined
  return source?.via === WEIXIN_MESSAGE_VIA || source?.via === WEIXIN_TASK_VIA
}

/**
 * Whether a user message is a real human prompt. The harness also injects
 * synthetic user messages (AGENTS.md instructions, system-prompt snapshots,
 * skill catalogs, compaction checkpoints) whose source.kind is not 'user';
 * those are context for the model, not something the user typed, and must
 * never be mirrored to WeChat.
 */
function isRealUserInput(event: SessionEvent): boolean {
  if (event.type !== 'user/message') return false
  const source = event.data.source as { kind?: string } | undefined
  return source?.kind === 'user'
}

/** One turn's mirror state. */
export interface TurnState {
  /** Whether any WeChat-initiated user message opened this turn. */
  weixinInitiated: boolean
  /** Last non-empty assistant text seen in this turn. */
  lastText: string
  /** Whether at least one non-empty assistant message was seen. */
  hasReply: boolean
}

/** Fresh turn state. */
export function freshTurnState(): TurnState {
  return { weixinInitiated: false, lastText: '', hasReply: false }
}

/** The turn number of the most recently opened turn. */
export function latestTurnOf(states: ReadonlyMap<number, TurnState>): number | undefined {
  let latest: number | undefined
  for (const turn of states.keys()) {
    if (latest === undefined || turn > latest) latest = turn
  }
  return latest
}

/**
 * One push to WeChat: the mirrored content plus which side of the
 * conversation produced it (user's web message vs the agent's reply), so the
 * push can carry a visible role tag.
 */
export interface MirrorPush {
  kind: 'user' | 'assistant'
  text: string
}

/**
 * Fold one session event into the per-turn mirror states. Returns the push
 * to send to WeChat right now (a web-originated user message, or the final
 * reply of a completed turn), or undefined when nothing should be pushed.
 */
export function foldMirrorEvent(states: Map<number, TurnState>, event: SessionEvent): MirrorPush | undefined {
  switch (event.type) {
    case 'turn/start': {
      states.set(event.data.turn, freshTurnState())
      return undefined
    }
    case 'user/message': {
      const turn = latestTurnOf(states)
      if (turn === undefined) return undefined
      const state = states.get(turn)
      if (state === undefined) return undefined
      if (isWeixinInitiated(event)) {
        state.weixinInitiated = true
        return undefined
      }
      // System-injected context (AGENTS.md, compaction checkpoints, skill
      // catalogs, ...) is not something the user typed - never mirror it.
      if (!isRealUserInput(event)) return undefined
      // Web-originated user message: mirror it to WeChat immediately so the
      // user sees their own web prompt on the phone.
      const text = textOf(event.data.content as { type: string; text?: string }[])
      return text === '' ? undefined : { kind: 'user', text }
    }
    case 'assistant/message': {
      const state = states.get(event.data.turn)
      if (state === undefined) return undefined
      const text = textOf(event.data.message.content as { type: string; text?: string }[])
      if (text !== '') {
        state.lastText = text
        state.hasReply = true
      }
      return undefined
    }
    case 'turn/end': {
      const state = states.get(event.data.turn)
      states.delete(event.data.turn)
      if (state === undefined) return undefined
      if (state.weixinInitiated) return undefined
      if (!state.hasReply) return undefined
      if (event.data.reason.kind !== 'completed') return undefined
      return state.lastText === '' ? undefined : { kind: 'assistant', text: state.lastText }
    }
    default:
      return undefined
  }
}

/** Role tag rendered before a mirrored user message on WeChat. */
export const USER_PUSH_PREFIX = '📤 你（电脑端）：'

/** Role tag rendered before a mirrored agent reply on WeChat. */
export const ASSISTANT_PUSH_PREFIX = '🤖 Agent：'

/**
 * Listens to the session/event feed for the bound session and mirrors the
 * conversation to WeChat. Host-owned, lives for the plugin lifetime; the
 * bound session id is read lazily so a binding switch takes effect
 * immediately.
 */
export class ReplyMirror {
  private readonly turns = new Map<number, TurnState>()
  private readonly disposeListener: () => void

  constructor(
    ctx: Context,
    private readonly engine: WeixinEngine,
    private readonly getBoundSessionId: () => string,
  ) {
    this.disposeListener = ctx.on('session/event', (session: Session, event: SessionEvent) => {
      if (String(session.id) !== this.getBoundSessionId()) return
      const toPush = foldMirrorEvent(this.turns, event)
      if (toPush !== undefined) void this.push(toPush)
    })
  }

  private async push(push: MirrorPush): Promise<void> {
    const text = push.kind === 'user' ? USER_PUSH_PREFIX + push.text : ASSISTANT_PUSH_PREFIX + push.text
    if (text === '') return
    const outcome = await this.engine.sendMessage(text)
    if (!outcome.ok) {
      console.log('[dsh-weixin] mirror push skipped: ' + (outcome.error ?? 'unknown'))
    }
  }

  dispose(): void {
    this.disposeListener()
    this.turns.clear()
  }
}
