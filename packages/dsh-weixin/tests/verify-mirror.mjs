// Standalone verification of the mirror fold logic extracted from the BUILT
// bundle (lib/index.js), so we test exactly what ships. Vitest cannot spawn
// workers under the file sandbox, so this script replaces `vitest run` here.
import fs from 'node:fs'

const bundlePath = new URL('../lib/index.js', import.meta.url)
const src = fs.readFileSync(bundlePath, 'utf8')
const start = src.indexOf('//#region src/mirror.ts')
const end = src.indexOf('//#endregion', start)
const mirrorSrc = src.slice(start, end)

// Extract one top-level `function name(...) { ... }` body (balanced braces).
function grab(name) {
  const i = mirrorSrc.indexOf('function ' + name + '(')
  if (i < 0) throw new Error('function not found: ' + name)
  let depth = 0
  let inStr = false
  let strCh = ''
  let j = i
  for (; j < mirrorSrc.length; j++) {
    const c = mirrorSrc[j]
    if (inStr) {
      if (c === strCh && mirrorSrc[j - 1] !== '\\') inStr = false
      continue
    }
    if (c === '"' || c === "'") {
      inStr = true
      strCh = c
      continue
    }
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) break
    }
  }
  return mirrorSrc.slice(i, j + 1)
}

const code = [
  'textOf',
  'isRealUserInput',
  'freshTurnState',
  'latestTurnOf',
  'foldMirrorEvent',
]
  .map(grab)
  .join('\n')

const foldMirrorEvent = new Function(code + '\nreturn foldMirrorEvent;')()

const turnStart = (t) => ({ type: 'turn/start', data: { turn: t } })
const userMsg = (t, text, source) => ({ type: 'user/message', data: { content: [{ type: 'text', text }], source } })
const assMsg = (t, text) => ({ type: 'assistant/message', data: { turn: t, message: { content: [{ type: 'text', text }] } } })
const turnEnd = (t) => ({ type: 'turn/end', data: { turn: t, reason: { kind: 'completed' } } })

let pass = 0
let fail = 0
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  ok ? pass++ : fail++
  console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (ok ? '' : '  got=' + JSON.stringify(got) + ' want=' + JSON.stringify(want)))
}

// 1. Normal web user message mirrors.
let s = new Map()
foldMirrorEvent(s, turnStart(1))
check('web user mirrors', foldMirrorEvent(s, userMsg(1, '帮我查一下', { kind: 'user' })), { kind: 'user', text: '帮我查一下' })
foldMirrorEvent(s, assMsg(1, 'final'))
check('final reply mirrors', foldMirrorEvent(s, turnEnd(1)), { kind: 'assistant', text: 'final' })

// 2. Compaction checkpoint NOT mirrored.
s = new Map()
foldMirrorEvent(s, turnStart(1))
check('compact checkpoint not mirrored', foldMirrorEvent(s, userMsg(1, '<compacted-summary>...', { kind: 'plugin', plugin: 'compact', compactionId: 'x' })), undefined)
check('turn with only checkpoint no reply push', foldMirrorEvent(s, turnEnd(1)), undefined)

// 3. System-prompt snapshot NOT mirrored.
s = new Map()
foldMirrorEvent(s, turnStart(1))
check('system-prompt snapshot not mirrored', foldMirrorEvent(s, userMsg(1, 'Current DSH file policy...', { kind: 'plugin', plugin: '@deepseek-ai/dsh-system-prompt', form: 'snapshot', sections: [] })), undefined)

// 4. Skill catalog NOT mirrored.
s = new Map()
foldMirrorEvent(s, turnStart(1))
check('skill catalog not mirrored', foldMirrorEvent(s, userMsg(1, 'skill list', { kind: 'skill-catalog', form: 'catalog', entries: [] })), undefined)

// 5. AGENTS.md instructions NOT mirrored.
s = new Map()
foldMirrorEvent(s, turnStart(1))
check('agent-instructions not mirrored', foldMirrorEvent(s, userMsg(1, 'AGENTS.md content', { kind: 'agent-instructions', form: 'instructions' })), undefined)

// 6. Real user after injections still mirrors.
s = new Map()
foldMirrorEvent(s, turnStart(1))
foldMirrorEvent(s, userMsg(1, '<compacted-summary>...', { kind: 'plugin', plugin: 'compact' }))
check('real user after compact mirrors', foldMirrorEvent(s, userMsg(1, '继续', { kind: 'user' })), { kind: 'user', text: '继续' })
foldMirrorEvent(s, assMsg(1, '好的'))
check('reply after compact still mirrors', foldMirrorEvent(s, turnEnd(1)), { kind: 'assistant', text: '好的' })

// 7. WeChat-initiated: user msg not echoed, but final reply IS mirrored
// (chat() returns immediately now; the mirror carries the answer back).
s = new Map()
foldMirrorEvent(s, turnStart(1))
check('weixin msg not echoed', foldMirrorEvent(s, userMsg(1, 'hi', { kind: 'user', via: 'weixin' })), undefined)
foldMirrorEvent(s, assMsg(1, 'wechat reply'))
check('weixin turn reply mirrored', foldMirrorEvent(s, turnEnd(1)), { kind: 'assistant', text: 'wechat reply' })

// 8. Scheduled-task turn fully skipped (task reports via weixin_send itself).
s = new Map()
foldMirrorEvent(s, turnStart(1))
check('weixin-task msg skipped', foldMirrorEvent(s, userMsg(1, 'task', { kind: 'user', via: 'weixin-task' })), undefined)
foldMirrorEvent(s, assMsg(1, 'task result'))
check('weixin-task reply skipped', foldMirrorEvent(s, turnEnd(1)), undefined)

console.log('--- ' + pass + ' passed, ' + fail + ' failed')
process.exit(fail ? 1 : 0)
