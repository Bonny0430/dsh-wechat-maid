import { useEffect, useState } from 'react'
import css from './panel.module.css'
import { WeixinPanel } from './WeixinPanel.tsx'
import { getPanelController, getWeixinApi } from './state.ts'

/**
 * Body marker class toggled while the WeChat panel is open. The kaori theme
 * hides its floating decorations (petals, companions, top caption) whenever
 * this marker is present, so the panel is never covered.
 */
export const WEIXIN_PANEL_BODY_MARK = 'dsh-weixin-panel-open'

/** Weixin panel overlay occupant (renders nothing while the panel is closed). */
export function WeixinOverlay() {
  const controller = getPanelController()
  const api = getWeixinApi()
  const [open, setOpen] = useState(() => controller?.getSnapshot().panelOpen ?? false)
  useEffect(() => controller?.subscribe(() => setOpen(controller.getSnapshot().panelOpen)), [controller])

  // Toggle the body marker so theme layers (kaori decorations) can hide.
  useEffect(() => {
    if (open) document.body.classList.add(WEIXIN_PANEL_BODY_MARK)
    else document.body.classList.remove(WEIXIN_PANEL_BODY_MARK)
    return () => document.body.classList.remove(WEIXIN_PANEL_BODY_MARK)
  }, [open])

  if (controller === undefined || api === undefined || !open) return null
  return (
    <div className={css.view} data-dsh-weixin-view="">
      <WeixinPanel controller={controller} api={api} />
    </div>
  )
}
