/**
 * Browser-half entry for the dsh-weixin plugin - runs inside the dsh web GUI.
 * Registers the dsh-weixin locale dictionaries and mounts the WeChat
 * connection panel through the official slot system (sidebar footer action
 * plus the shell overlay layer). Also mirrors the client sessions runtime's
 * list snapshot so the panel can offer a session binding picker, and
 * auto-follows the session currently open in the web GUI so WeChat is
 * 1:1 with whatever conversation the user is looking at.
 */
import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import { WeixinApi } from './api.ts'
import { en, zh, type WeixinKey } from './locales.ts'
import { WeixinOverlay } from './panel-overlay.tsx'
import { WeixinSettingsCard } from './WeixinSettingsCard.tsx'
import { WeixinSidebarEntry } from './sidebar-entry.tsx'
import {
  PanelController,
  setCurrentSessionId,
  setPanelState,
  setSessionList,
  type WeixinSessionEntry,
} from './state.ts'
import { tt } from './helpers.ts'

/** Locale namespace this plugin owns. */
const NS = 'dsh-weixin'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'dsh-weixin': WeixinKey
  }
  interface SlotMap {
    'sidebar.footer.action': { kind: 'list'; scope: 'root'; owner: { wide: boolean } }
    'shell.overlay': { kind: 'list'; scope: 'root'; owner: { children?: never } }
    'settings.plugin.item': { kind: 'list'; scope: 'root'; owner: { children?: never } }
  }
}

/** Required services. */
export const inject = ['slots', 'locale', 'sessions']

/** Mount the WeChat panel. */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-weixin: dictionaries')

  const api = new WeixinApi()
  setPanelState(new PanelController(), api)

  // Mirror the sessions list into the module store for the binding picker and
  // auto-follow the session currently open in the web GUI: whenever `current`
  // changes (or the list first loads), rebind WeChat to that session so the
  // mirror follows the conversation the user is actually looking at.
  // The sessions runtime is required (injected above); guard for robustness.
  const sessions = ctx.get('sessions') as {
    list?: {
      getSnapshot(): unknown
      subscribe(fn: () => void): () => void
    }
  } | undefined
  if (sessions?.list !== undefined) {
    let lastBound: string | undefined
    const project = (): void => {
      const snapshot = sessions.list!.getSnapshot() as {
        current?: unknown
        byId?: Record<string, { id?: unknown; displayTitle?: unknown; blank?: unknown; origin?: unknown }>
      }
      const rows: WeixinSessionEntry[] = []
      const byId = snapshot.byId ?? {}
      for (const id of Object.keys(byId)) {
        const row = byId[id]
        rows.push({ id: id, title: typeof row?.displayTitle === 'string' ? row.displayTitle : id })
      }
      rows.sort((a, b) => a.title.localeCompare(b.title))
      setSessionList(rows)

      // Auto-follow the current web session (skip blank / subagent rows).
      const current = snapshot.current
      if (typeof current === 'string' && current !== '' && current !== lastBound) {
        const row = byId[current]
        if (row?.blank !== true && row?.origin !== 'subagent') {
          lastBound = current
          setCurrentSessionId(current)
          void api.setBinding(current).catch(() => { /* transient failures are fine */ })
        }
      }
    }
    project()
    ctx.effect(() => sessions.list!.subscribe(project), 'dsh-weixin: sessions mirror')
  }

  ctx.slots.inject('settings.plugin.item', () => ctx.slots.register({
    name: 'settings.plugin.item',
    id: 'dsh-weixin',
    order: 120,
    locale: NS,
  }, WeixinSettingsCard))

  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action',
    id: 'weixin',
    order: 80,
    label: () => tt('entry.label'),
  }, WeixinSidebarEntry))

  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'weixin-panel',
    order: 80,
  }, WeixinOverlay))
}
