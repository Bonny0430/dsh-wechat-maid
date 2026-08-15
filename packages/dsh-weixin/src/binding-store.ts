/**
 * BindingStore - durable "which session is 1:1 bound to WeChat" persistence
 * in ~/.dsh/dsh-weixin-binding.json. The bound session id decides where
 * inbound WeChat messages route and which session's replies get mirrored
 * back to WeChat. Defaults to the legacy shared session 'dsh-weixin'.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** The single durable file. */
const BINDING_FILE = join(homedir(), '.dsh', 'dsh-weixin-binding.json')

/** Legacy default: the original shared session. */
export const DEFAULT_BOUND_SESSION = 'dsh-weixin'

/** Owns the durable binding: load (seeding the default) and save. */
export class BindingStore {
  /** Current bound session id; 'dsh-weixin' until the user picks another. */
  load(): string {
    try {
      if (!existsSync(BINDING_FILE)) return DEFAULT_BOUND_SESSION
      const parsed: unknown = JSON.parse(readFileSync(BINDING_FILE, 'utf8'))
      if (typeof parsed === 'object' && parsed !== null) {
        const sessionId = (parsed as { sessionId?: unknown }).sessionId
        if (typeof sessionId === 'string' && sessionId !== '') return sessionId
      }
    } catch {
      // corrupt or unreadable file: fall through to the default
    }
    return DEFAULT_BOUND_SESSION
  }

  save(sessionId: string): void {
    mkdirSync(dirname(BINDING_FILE), { recursive: true })
    writeFileSync(BINDING_FILE, JSON.stringify({ sessionId }, null, 2), 'utf8')
  }
}
