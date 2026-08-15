// Inspect session events around the latest approval/asked in a session log.
import fs from 'node:fs'
import z from 'node:zlib'

const ZSTD_MAGIC = 4247762216

function scanZstdFrames(buffer) {
  const frames = []
  let offset = 0
  while (offset < buffer.length) {
    const start = offset
    if (buffer.length - offset < 4) break
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) break
    offset += 4
    const descriptor = buffer.readUInt8(offset)
    offset += 1
    const contentSizeFlag = descriptor >>> 6
    const singleSegment = (descriptor & 32) !== 0
    const checksum = (descriptor & 4) !== 0
    const dictionaryFlag = descriptor & 3
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag
    offset += (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes
    for (;;) {
      const blockHeader = buffer.readUIntLE(offset, 3)
      offset += 3
      const lastBlock = (blockHeader & 1) !== 0
      const blockType = (blockHeader >>> 1) & 3
      const blockSize = blockHeader >>> 3
      offset += blockType === 1 ? 1 : blockSize
      if (lastBlock) break
    }
    if (checksum) offset += 4
    frames.push({ start, end: offset })
  }
  return frames
}

const sessionId = process.argv[2] ?? 'dsh-weixin'
const prefix = process.argv[3] ?? ''
const path = `C:/Users/86198/.dsh/sessions/--D-86198-Documents--/${sessionId}/session.jsonl.zstd`
const buf = fs.readFileSync(path)
let txt = ''
for (const fr of scanZstdFrames(buf)) {
  try {
    txt += z.zstdDecompressSync(buf.subarray(fr.start, fr.end)).toString('utf8')
  } catch {}
}
const evs = txt
  .split('\n')
  .filter(Boolean)
  .map((l) => {
    try {
      const x = JSON.parse(l)
      return { ...x, t: new Date(x.time) }
    } catch {
      return null
    }
  })
  .filter(Boolean)

const asked = evs.filter((e) => e.type === 'approval/asked' && (prefix === '' || e.data.id.startsWith(prefix)))
if (asked.length === 0) {
  console.log('no matching approval/asked')
  process.exit(0)
}
const last = asked[asked.length - 1]
console.log('latest asked at: ' + last.t.toISOString() + ' id=' + last.data.id)
const idx = evs.indexOf(last)
for (const e of evs.slice(Math.max(0, idx - 2), Math.min(evs.length, idx + 26))) {
  let desc = ''
  if (e.type === 'agent/inbox/spliced') desc = JSON.stringify(e.data).slice(0, 300)
  if (e.type === 'user/message')
    desc =
      'source=' +
      JSON.stringify(e.data.source) +
      ' text=' +
      JSON.stringify((e.data.content || []).map((b) => b.text || '').join('')).slice(0, 80)
  if (e.type === 'approval/asked') desc = 'id=' + e.data.id + ' tool=' + e.data.toolName + ' callId=' + (e.data.callId || '')
  if (e.type === 'approval/decided') desc = 'id=' + e.data.id + ' outcome=' + e.data.outcome
  if (e.type === 'tool/result')
    desc =
      'callId=' +
      (e.data.message?.source?.callId || '') +
      ' isError=' +
      e.data.message?.isError +
      ' text=' +
      JSON.stringify(e.data.message?.content || []).slice(0, 200)
  if (e.type === 'turn/end') desc = 'reason=' + JSON.stringify(e.data.reason)
  if (e.type === 'step/end') desc = 'step=' + e.data.step
  console.log(
    e.t.toISOString().slice(11, 19) + '.' + String(e.t.getMilliseconds()).padStart(3, '0') + ' ' + e.type + ' ' + desc,
  )
}
