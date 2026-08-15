/**
 * Module-level panel state: the controller and API client are created in
 * apply() and shared with the slot components through these accessors.
 * The session list (for the binding picker) is mirrored from the client
 * sessions runtime by apply() and read by the panel.
 */
import type { WeixinApi } from './api.ts'

/** Immutable controller snapshot for UI subscriptions. */
export interface PanelControllerSnapshot {
  panelOpen: boolean
}

/** One selectable session row for the binding picker. */
export interface WeixinSessionEntry {
  id: string
  title: string
}

/** The panel state owner the sidebar entry toggles and the view renders from. */
export class PanelController {
  private panelOpen = false
  private listeners = new Set<() => void>()

  getSnapshot(): PanelControllerSnapshot {
    return { panelOpen: this.panelOpen }
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }

  open(): void {
    if (this.panelOpen) return
    this.panelOpen = true
    this.notify()
  }

  close(): void {
    if (!this.panelOpen) return
    this.panelOpen = false
    this.notify()
  }

  toggle(): void {
    if (this.panelOpen) this.close()
    else this.open()
  }

  private notify(): void {
    for (const fn of [...this.listeners]) fn()
  }
}

let controller: PanelController | undefined
let api: WeixinApi | undefined
let sessionList: WeixinSessionEntry[] = []
let sessionListListeners = new Set<() => void>()

/** Record the live panel state (called once from apply). */
export function setPanelState(nextController: PanelController, nextApi: WeixinApi): void {
  controller = nextController
  api = nextApi
}

/** The panel controller (undefined before apply). */
export function getPanelController(): PanelController | undefined {
  return controller
}

/** The Weixin API client (undefined before apply). */
export function getWeixinApi(): WeixinApi | undefined {
  return api
}

/** Replace the session list (called from apply on every sessions snapshot). */
export function setSessionList(list: WeixinSessionEntry[]): void {
  sessionList = list
  for (const fn of [...sessionListListeners]) fn()
}

/** Current session list snapshot. */
export function getSessionList(): WeixinSessionEntry[] {
  return sessionList
}

/** Subscribe to session-list changes. */
export function subscribeSessionList(fn: () => void): () => void {
  sessionListListeners.add(fn)
  return () => { sessionListListeners.delete(fn) }
}

let currentSessionId: string | undefined
let currentSessionListeners = new Set<() => void>()

/** Record the session id currently open in the web GUI (called from apply). */
export function setCurrentSessionId(id: string | undefined): void {
  if (id === currentSessionId) return
  currentSessionId = id
  for (const fn of [...currentSessionListeners]) fn()
}

/** The session id currently open in the web GUI. */
export function getCurrentSessionId(): string | undefined {
  return currentSessionId
}

/** Subscribe to current-session changes. */
export function subscribeCurrentSession(fn: () => void): () => void {
  currentSessionListeners.add(fn)
  return () => { currentSessionListeners.delete(fn) }
}
