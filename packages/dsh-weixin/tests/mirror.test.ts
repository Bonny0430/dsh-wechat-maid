/**
 * Mirror-layer tests: the pure event fold that decides whether a turn's final
 * reply gets pushed to WeChat. Covers the "only final reply" policy and the
 * echo-avoidance rules (WeChat-initiated and scheduled-task turns are not
 * mirrored).
 */

import { describe, expect, it } from 'vitest'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { foldMirrorEvent, freshTurnState, type TurnState } from '../src/mirror.ts'

function turnStart(turn: number): SessionEvent {
  return { seq: 0, time: 0, type: 'turn/start', data: { turn } } as never
}

function userMessage(turn: number, via?: string, text = 'hi'): SessionEvent {
  const source = via === undefined ? { kind: 'user' as const } : { kind: 'user' as const, via }
  return {
    seq: 0, time: 0, type: 'user/message', surfaceOp: 'append',
    data: { id: 'u' + turn, role: 'user' as const, content: [{ type: 'text', text }], source },
  } as never
}

function injectedMessage(turn: number, plugin: string, text = 'context'): SessionEvent {
  return {
    seq: 0, time: 0, type: 'user/message', surfaceOp: 'replace',
    data: {
      id: 'i' + turn, role: 'user' as const,
      content: [{ type: 'text', text }],
      source: { kind: 'plugin' as const, plugin },
    },
  } as never
}

function assistantMessage(turn: number, text: string): SessionEvent {
  return {
    seq: 0, time: 0, type: 'assistant/message', surfaceOp: 'append',
    data: {
      turn, step: 1,
      message: {
        id: 'a' + turn, role: 'assistant' as const,
        content: [{ type: 'text', text }],
        source: { kind: 'model' as const, provider: 'p', model: 'm' },
      },
    },
  } as never
}

function turnEnd(turn: number, reason: { kind: 'completed' } | { kind: 'error'; error: { message: string } }): SessionEvent {
  return { seq: 0, time: 0, type: 'turn/end', data: { turn, reason } } as never
}

describe('foldMirrorEvent', () => {
  it('mirrors the web user message and then the final reply of a completed turn', () => {
    const states = new Map<number, TurnState>()
    expect(foldMirrorEvent(states, turnStart(1))).toBeUndefined()
    expect(foldMirrorEvent(states, userMessage(1, undefined, '帮我查一下'))).toEqual({ kind: 'user', text: '帮我查一下' })
    expect(foldMirrorEvent(states, assistantMessage(1, 'first draft'))).toBeUndefined()
    expect(foldMirrorEvent(states, assistantMessage(1, 'final answer'))).toBeUndefined()
    expect(foldMirrorEvent(states, turnEnd(1, { kind: 'completed' }))).toEqual({ kind: 'assistant', text: 'final answer' })
    expect(states.size).toBe(0)
  })

  it('does not echo a WeChat user message but mirrors the final reply (chat() no longer returns it)', () => {
    const states = new Map<number, TurnState>()
    foldMirrorEvent(states, turnStart(1))
    expect(foldMirrorEvent(states, userMessage(1, 'weixin'))).toBeUndefined()
    expect(foldMirrorEvent(states, assistantMessage(1, 'reply to wechat'))).toBeUndefined()
    expect(foldMirrorEvent(states, turnEnd(1, { kind: 'completed' }))).toEqual({ kind: 'assistant', text: 'reply to wechat' })
  })

  it('does not mirror a scheduled-task turn (task reports via weixin_send itself)', () => {
    const states = new Map<number, TurnState>()
    foldMirrorEvent(states, turnStart(1))
    expect(foldMirrorEvent(states, userMessage(1, 'weixin-task'))).toBeUndefined()
    expect(foldMirrorEvent(states, assistantMessage(1, 'task result'))).toBeUndefined()
    expect(foldMirrorEvent(states, turnEnd(1, { kind: 'completed' }))).toBeUndefined()
  })

  it('does not push a turn that errored', () => {
    const states = new Map<number, TurnState>()
    foldMirrorEvent(states, turnStart(1))
    foldMirrorEvent(states, userMessage(1))
    foldMirrorEvent(states, assistantMessage(1, 'partial'))
    expect(foldMirrorEvent(states, turnEnd(1, { kind: 'error', error: { message: 'boom' } }))).toBeUndefined()
  })

  it('does not push a final reply for a turn with no assistant reply', () => {
    const states = new Map<number, TurnState>()
    foldMirrorEvent(states, turnStart(1))
    expect(foldMirrorEvent(states, userMessage(1))).toEqual({ kind: 'user', text: 'hi' })
    expect(foldMirrorEvent(states, turnEnd(1, { kind: 'completed' }))).toBeUndefined()
  })

  it('never mirrors system-injected context (compaction checkpoint, AGENTS.md, ...)', () => {
    const states = new Map<number, TurnState>()
    foldMirrorEvent(states, turnStart(1))
    // Compaction checkpoint: kind='plugin' plugin='compact'
    expect(foldMirrorEvent(states, injectedMessage(1, 'compact', '<compacted-summary>...'))).toBeUndefined()
    expect(foldMirrorEvent(states, assistantMessage(1, 'understood'))).toBeUndefined()
    // A turn containing ONLY injected context produces no user push and no reply push.
    expect(foldMirrorEvent(states, turnEnd(1, { kind: 'completed' }))).toBeUndefined()
  })

  it('does not count an injected message as the turn-opening user input', () => {
    const states = new Map<number, TurnState>()
    foldMirrorEvent(states, turnStart(1))
    foldMirrorEvent(states, injectedMessage(1, '@deepseek-ai/dsh-system-prompt', 'Current DSH file policy...'))
    foldMirrorEvent(states, injectedMessage(1, 'compact', '<compacted-summary>...'))
    // The real user message that follows still mirrors.
    expect(foldMirrorEvent(states, userMessage(1, undefined, '继续'))).toEqual({ kind: 'user', text: '继续' })
    foldMirrorEvent(states, assistantMessage(1, '好的'))
    expect(foldMirrorEvent(states, turnEnd(1, { kind: 'completed' }))).toEqual({ kind: 'assistant', text: '好的' })
  })

  it('keeps turns independent', () => {
    const states = new Map<number, TurnState>()
    foldMirrorEvent(states, turnStart(1))
    foldMirrorEvent(states, turnStart(2))
    expect(foldMirrorEvent(states, userMessage(1))).toEqual({ kind: 'user', text: 'hi' })
    expect(foldMirrorEvent(states, userMessage(2, 'weixin'))).toBeUndefined()
    expect(foldMirrorEvent(states, assistantMessage(1, 'web reply'))).toBeUndefined()
    expect(foldMirrorEvent(states, assistantMessage(2, 'wechat reply'))).toBeUndefined()
    expect(foldMirrorEvent(states, turnEnd(1, { kind: 'completed' }))).toEqual({ kind: 'assistant', text: 'web reply' })
    expect(foldMirrorEvent(states, turnEnd(2, { kind: 'completed' }))).toEqual({ kind: 'assistant', text: 'wechat reply' })
  })
})

describe('freshTurnState', () => {
  it('starts clean', () => {
    expect(freshTurnState()).toEqual({ weixinInitiated: false, taskInitiated: false, lastText: '', hasReply: false })
  })
})
