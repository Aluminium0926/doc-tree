// 生成应用图标 build/icon.ico + build/icon.png（无外部素材依赖）
import fs from 'node:fs'
import path from 'node:path'
import { createCanvas } from '@napi-rs/canvas'

const OUT_DIR = path.join(process.cwd(), 'desktop')
fs.mkdirSync(OUT_DIR, { recursive: true })

function draw(size) {
  const c = createCanvas(size, size)
  const ctx = c.getContext('2d')
  const r = size * 0.22
  // 圆角底 + 渐变
  const g = ctx.createLinearGradient(0, 0, size, size)
  g.addColorStop(0, '#6d8dff')
  g.addColorStop(1, '#4d6bff')
  ctx.fillStyle = g
  ctx.beginPath()
  ctx.roundRect(0, 0, size, size, r)
  ctx.fill()
  // 白色书本/树形标记
  ctx.fillStyle = '#ffffff'
  ctx.beginPath()
  ctx.roundRect(size * 0.26, size * 0.2, size * 0.48, size * 0.6, size * 0.06)
  ctx.fill()
  ctx.fillStyle = '#4d6bff'
  const line = size * 0.035
  for (let i = 0; i < 3; i++) {
    ctx.beginPath()
    ctx.roundRect(size * 0.33, size * 0.32 + i * size * 0.13, size * 0.34, line, line / 2)
    ctx.fill()
  }
  return c
}

const sizes = [16, 32, 48, 64, 128, 256]
const pngs = sizes.map((s) => draw(s).toBuffer('image/png'))
fs.writeFileSync(path.join(OUT_DIR, 'icon.png'), pngs[pngs.length - 1])

// ICO 容器（PNG 压缩条目）
const count = sizes.length
const header = Buffer.alloc(6)
header.writeUInt16LE(0, 0)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(count, 4)
let offset = 6 + count * 16
const entries = []
for (let i = 0; i < count; i++) {
  const e = Buffer.alloc(16)
  const s = sizes[i]
  e.writeUInt8(s >= 256 ? 0 : s, 0)
  e.writeUInt8(s >= 256 ? 0 : s, 1)
  e.writeUInt8(0, 2)
  e.writeUInt8(0, 3)
  e.writeUInt16LE(1, 4)
  e.writeUInt16LE(32, 6)
  e.writeUInt32LE(pngs[i].length, 8)
  e.writeUInt32LE(offset, 12)
  offset += pngs[i].length
  entries.push(e)
}
fs.writeFileSync(path.join(OUT_DIR, 'icon.ico'), Buffer.concat([header, ...entries, ...pngs]))
console.log('icon.ico', fs.statSync(path.join(OUT_DIR, 'icon.ico')).size, 'bytes')
