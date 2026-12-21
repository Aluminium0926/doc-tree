// 移动 Web 构建产物冷启动测试：真实浏览器、静态托管、离线重载
// 用法：node scripts/test-mobile.mjs
import http from 'node:http'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer-core'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { createCanvas } from '@napi-rs/canvas'

const here = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(here, '..')
const WWW = path.join(ROOT, 'mobile', 'www')
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, timeout = 8000, interval = 80) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    try {
      if (await fn()) return true
    } catch {}
    await sleep(interval)
  }
  return false
}
let pass = 0
const fails = []
function ok(name, cond, extra = '') {
  if (cond) {
    pass++
    console.log('  ok   ' + name)
  } else {
    fails.push(name + (extra ? ' → ' + extra : ''))
    console.log('  FAIL ' + name + (extra ? ' → ' + extra : ''))
  }
}

console.log('=== 03 移动 Web 构建与冷启动 ===')
// 从空目录重新构建，避免手工补文件掩盖漏包
fs.rmSync(WWW, { recursive: true, force: true })
execFileSync(process.execPath, [path.join(ROOT, 'mobile', 'build.mjs')], { cwd: ROOT, stdio: 'pipe' })
for (const rel of ['app.js', 'chem.js', 'plot.js', 'theme.js', 'index.html', 'sw.js', 'manifest.webmanifest', 'icon.svg', 'src/bootstrap.js', 'src/context.mjs', 'modules/tree.js']) {
  ok('构建产物包含 ' + rel, fs.existsSync(path.join(WWW, rel)))
}
for (const [rel, needle] of [
  ['app.js', './plot.js'],
  ['modules/tree.js', '../plot.js']
]) {
  ok(rel + ' 的绘图依赖已随包发布', fs.readFileSync(path.join(WWW, rel), 'utf8').includes(needle))
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.bcmap': 'application/octet-stream'
}

async function makePdfBytes(text) {
  const pdf = await PDFDocument.create()
  const page = pdf.addPage([360, 180])
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  page.drawText(text, { x: 24, y: 96, size: 18, font })
  return Buffer.from(await pdf.save())
}
function makePngBytes(color) {
  const c = createCanvas(8, 8)
  const x = c.getContext('2d')
  x.fillStyle = color
  x.fillRect(0, 0, 8, 8)
  return c.toBuffer('image/png')
}

// 模拟模型服务（CORS，允许静态站点直连）
let llmRequests = 0
const streamBodies = []
const mobileGates = new Map()
// 历史消息会重复包含先前的测试标记，每个暂停点只消费一次。
const usedGates = new Set()
function makeMobileGate(id) {
  let release
  const p = new Promise((r) => {
    release = r
  })
  mobileGates.set(id, { p, release: () => { mobileGates.delete(id); release() } })
  return p
}
function releaseMobileGate(id) {
  const g = mobileGates.get(id)
  if (g) g.release()
}
async function waitMobileGate(id, timeout = 8000) {
  return waitFor(() => mobileGates.has(id), timeout, 40)
}
let holdSummary = false
let summaryStarted = null
let summaryStartedResolve = null
let summaryRelease = null
function armSummaryHold() {
  holdSummary = true
  summaryRelease = null
  summaryStarted = new Promise((r) => {
    summaryStartedResolve = r
  })
}
function releaseSummaryHold() {
  holdSummary = false
  const r = summaryRelease
  summaryRelease = null
  if (r) r()
}
const mock = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Headers', '*')
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
  if (req.method === 'OPTIONS') {
    res.writeHead(204)
    return res.end()
  }
  let raw = ''
  for await (const c of req) raw += c
  const body = JSON.parse(raw || '{}')
  llmRequests++
  const sys = (body.messages || []).find((m) => m.role === 'system')?.content || ''
  if (!body.stream) {
    res.writeHead(200, { 'content-type': 'application/json' })
    if (sys.includes('标题生成器')) return res.end(JSON.stringify({ choices: [{ message: { content: '移动端短标题' } }] }))
    if (sys.includes('文档分析助手')) {
      if (holdSummary) {
        if (summaryStartedResolve) summaryStartedResolve()
        await new Promise((r) => {
          summaryRelease = r
        })
      }
      return res.end(JSON.stringify({ choices: [{ message: { content: '移动端摘要' } }] }))
    }
    return res.end(JSON.stringify({ choices: [{ message: { content: '好的' } }] }))
  }
  streamBodies.push(body)
  const lastUser = [...(body.messages || [])].reverse().find((m) => m.role === 'user')
  const lastUserText = Array.isArray(lastUser?.content)
    ? lastUser.content.filter((p) => p.type === 'text').map((p) => p.text).join(' ')
    : String(lastUser?.content || '')
  const hasToolMsg = (body.messages || []).some((m) => m.role === 'tool')
  const toolMatch = hasToolMsg ? null : lastUserText.match(/\[\[tool:(\w+):(\d+)\]\]/)
  const gateMatches = hasToolMsg ? [] : [...JSON.stringify(body.messages || '').matchAll(/@GATE:([A-Za-z0-9]+)@/g)]
  const gateId = gateMatches.length ? gateMatches[gateMatches.length - 1][1] : ''
  if (gateId && !usedGates.has(gateId)) {
    usedGates.add(gateId)
    await makeMobileGate(gateId)
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  if (toolMatch) {
    const call = {
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: 'call_mobile_1',
                type: 'function',
                function: { name: toolMatch[1], arguments: JSON.stringify(toolMatch[1] === 'read_pages'
                  ? { from: 1, to: Number(toolMatch[2]) } : { page: Number(toolMatch[2]) }) }
              }
            ]
          }
        }
      ]
    }
    res.write(`data: ${JSON.stringify(call)}\n\n`)
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`)
    res.write('data: [DONE]\n\n')
    res.end()
    return
  }
  res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '模拟回答：移动端提问成功' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 } })}\n\n`)
  res.write('data: [DONE]\n\n')
  res.end()
})
await new Promise((r) => mock.listen(0, '127.0.0.1', r))
const MOCK_BASE = `http://127.0.0.1:${mock.address().port}`

// 静态托管：同时支持根路径和 /sub/ 子路径部署
const staticServer = http.createServer((req, res) => {
  let p = decodeURIComponent((req.url || '/').split('?')[0])
  if (p === '/sub' || p.startsWith('/sub/')) p = p.slice(4) || '/'
  if (p === '/') p = '/index.html'
  const file = path.resolve(WWW, '.' + p)
  if (!file.startsWith(WWW) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { 'content-type': 'text/plain' })
    return res.end('not found')
  }
  res.writeHead(200, {
    'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'cache-control': 'no-cache'
  })
  fs.createReadStream(file).pipe(res)
})
await new Promise((r) => staticServer.listen(0, '127.0.0.1', r))
const STATIC_BASE = `http://127.0.0.1:${staticServer.address().port}`
const PDF_A = await makePdfBytes('Document A only')
const PDF_B = await makePdfBytes('Document B only')
const PNG_A = makePngBytes('#d94b4b')
const PNG_B = makePngBytes('#3b6fd9')

const config = {
  baseUrl: MOCK_BASE + '/v1',
  apiKey: 'sk-test',
  model: 'mock',
  visionModel: 'mock',
  apiFormat: 'auto',
  visionFormat: 'auto',
  effort: 'max',
  pageImage: 'never',
  visionBaseUrl: '',
  visionApiKey: '',
  temperature: 0.3
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-first-run', '--no-default-browser-check', '--lang=zh-CN'],
  defaultViewport: { width: 900, height: 900 }
})

const tmpTxt = path.join(os.tmpdir(), `doctree-mobile-${Date.now()}.txt`)
await fsp.writeFile(tmpTxt, '移动端冷启动测试文档。\n第二段内容。', 'utf8')

async function newMobilePage({ seedOldCache = false } = {}) {
  const ctx = await browser.createBrowserContext()
  const page = await ctx.newPage()
  const errors = []
  const badScripts = []
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
  page.on('response', (res) => {
    const u = res.url()
    if (res.status() >= 400 && /\.(js|mjs|css|webmanifest|svg)(\?|$)/.test(u)) badScripts.push(`${res.status()} ${u}`)
  })
  await page.evaluateOnNewDocument((cfg) => {
    try {
      localStorage.setItem('dt:seenWelcome', '1')
      localStorage.setItem('dt:verCheckOff', '1')
      localStorage.setItem('dt:config', JSON.stringify(cfg))
    } catch {}
  }, config)
  if (seedOldCache) {
    await page.goto(STATIC_BASE + '/manifest.webmanifest', { waitUntil: 'load' })
    await page.evaluate(async () => {
      const old = await caches.open('doctree-v3')
      await old.put('/legacy-cache-marker', new Response('old'))
      const other = await caches.open('other-app')
      await other.put('/other-app-marker', new Response('keep-me'))
      const current = await caches.open('doctree-v4')
      await current.put('/current-v4-marker', new Response('v4-marker'))
    })
  }
  return { ctx, page, errors, badScripts }
}

async function bootAndImport(url) {
  const { ctx, page, errors, badScripts } = await newMobilePage()
  await page.goto(url, { waitUntil: 'load' })
  await page.waitForFunction(() => window.DT_LOCAL === true && document.querySelector('#file-input'), { timeout: 20000 })
  const fileInput = await page.$('#file-input')
  await fileInput.uploadFile(tmpTxt)
  await page.waitForFunction(() => document.querySelectorAll('.doc-item').length >= 1, { timeout: 20000 })
  return { ctx, page, errors, badScripts }
}

async function importInPage(page, name, bytes) {
  const b64 = Buffer.from(bytes).toString('base64')
  return page.evaluate(
    async ({ b64, name }) => {
      const bin = atob(b64)
      const arr = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i)
      const r = await fetch('/api/import', {
        method: 'POST',
        headers: { 'x-filename': encodeURIComponent(name), 'content-type': 'application/octet-stream' },
        body: arr
      })
      return await r.json()
    },
    { b64, name }
  )
}
async function openPageDoc(page, id) {
  await page.evaluate((docId) => document.querySelector(`.doc-item[data-id="${docId}"]`)?.click(), id)
  await page.waitForFunction(
    async (docId) => {
      const { S } = await import('/modules/state.js')
      return S.doc?.id === docId
    },
    { timeout: 12000 },
    id
  )
}
async function setPageImageMode(page, mode) {
  await page.evaluate((m) => {
    let cfg = {}
    try {
      cfg = JSON.parse(localStorage.getItem('dt:config') || '{}')
    } catch {}
    cfg.pageImage = m
    localStorage.setItem('dt:config', JSON.stringify(cfg))
  }, mode)
}
async function startLocalRequest(page, key, pathname, body) {
  await page.evaluate(
    ({ key, pathname, body }) => {
      window.__dtApiPromises ||= {}
      window.__dtApiPromises[key] = fetch(pathname, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      }).then(async (r) => ({ status: r.status, text: await r.text() }))
    },
    { key, pathname, body }
  )
}
async function awaitLocalRequest(page, key) {
  return page.evaluate(async (key) => await window.__dtApiPromises[key], key)
}
async function askLocalApi(page, body, pathname = '/api/ask') {
  return page.evaluate(
    async ({ body, pathname }) => {
      const r = await fetch(pathname, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      })
      const text = await r.text()
      const events = text
        .split('\n')
        .filter((s) => s.startsWith('data: '))
        .map((s) => JSON.parse(s.slice(6)))
      return { status: r.status, text, events, node: events.find((e) => e.type === 'done')?.node || null }
    },
    { body, pathname }
  )
}

// 根路径：冷启动 → 导入 → 模拟提问
{
  const { ctx, page, errors, badScripts } = await bootAndImport(STATIC_BASE + '/')
  ok('根路径主程序加载成功', await page.evaluate(() => Boolean(window.DT_LOCAL && document.querySelector('#btn-send'))))
  ok('根路径没有关键脚本 4xx/5xx', badScripts.length === 0, badScripts.slice(0, 5).join(' | '))
  ok('根路径导入后列表有一份文档', (await page.$$eval('.doc-item', (els) => els.length)) === 1)
  await page.evaluate(() => document.querySelector('.doc-item')?.click())
  await page.waitForFunction(() => document.querySelector('#doc-title')?.textContent !== '未打开文档', { timeout: 10000 })
  await page.evaluate(() => {
    const q = document.querySelector('#q')
    q.value = '移动端模拟提问'
    q.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await page.evaluate(() => document.querySelector('#btn-send')?.click())
  await page.waitForFunction(() => [...document.querySelectorAll('.node .answer')].some((e) => e.textContent.includes('模拟回答')), { timeout: 20000 })
  const answer = await page.$eval('.node .answer', (e) => e.textContent)
  ok('根路径完成一次模拟提问', answer.includes('模拟回答'), answer.slice(0, 120))
  const mobileUsage = await page.evaluate(async () => (await (await fetch('/api/usage')).json()))
  ok('移动端用量接口可用', mobileUsage?.totals?.requests >= 1, JSON.stringify(mobileUsage?.totals))
  ok('根路径没有未捕获 JS 错误', errors.length === 0, errors.slice(0, 5).join(' | '))

  // 离线：等 Service Worker 接管并完成一次在线重载（让带查询串的模块进入缓存）
  const swState = await page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) return { ok: false, reason: 'no sw' }
    const reg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((r) => setTimeout(() => r(null), 8000))
    ])
    if (!reg) return { ok: false, reason: 'ready timeout' }
    return { ok: true, active: Boolean(reg.active), script: reg.active?.scriptURL || '' }
  })
  ok('Service Worker 已激活', swState.ok && swState.active, JSON.stringify(swState))
  await page.reload({ waitUntil: 'load' })
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), { timeout: 10000 }).catch(() => {})
  await page.waitForFunction(() => document.querySelectorAll('.doc-item').length >= 1, { timeout: 15000 })
  const cached = await page.evaluate(async () => {
    const keys = await caches.keys()
    const markerGone = !(await caches.has('doctree-v3'))
    return { keys, markerGone }
  })
  ok('新缓存版本清理旧缓存', cached.keys.includes('doctree-v4') && !cached.keys.includes('doctree-v3'), JSON.stringify(cached.keys))
  await page.setOfflineMode(true)
  await page.reload({ waitUntil: 'load' })
  await page.waitForFunction(() => window.DT_LOCAL === true && document.querySelectorAll('.doc-item').length >= 1, { timeout: 15000 })
  const offlineDocs = await page.$$eval('.doc-item', (els) => els.length)
  ok('断网重载后主程序与文档列表仍可用', offlineDocs >= 1, String(offlineDocs))
  await page.setOfflineMode(false)

  // 移动端独立 IndexedDB 存储：摘要写回不覆盖高亮、不复活已删文档
  armSummaryHold()
  const race = await page.evaluate(async () => {
    const r = await fetch('/api/import', {
      method: 'POST',
      headers: { 'x-filename': encodeURIComponent('移动摘要竞态.txt'), 'content-type': 'text/plain' },
      body: '摘要竞态测试内容'
    })
    return await r.json()
  })
  await Promise.race([summaryStarted, sleep(8000)])
  const raceId = race?.doc?.id
  ok('移动端摘要竞态文档导入成功', Boolean(raceId), JSON.stringify(race))
  await page.evaluate(async (id) => {
    await fetch('/api/highlights', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ docId: id, highlights: [{ page: 1, quote: 'hi' }] })
    })
  }, raceId)
  releaseSummaryHold()
  const summaryWritten = await waitFor(async () => {
    const d = await page.evaluate(async (id) => (await (await fetch('/api/doc/' + id)).json()).doc, raceId)
    return d?.summary === '移动端摘要'
  }, 10000)
  const raceDoc = await page.evaluate(async (id) => (await (await fetch('/api/doc/' + id)).json()).doc, raceId)
  ok('移动端摘要写回不覆盖高亮', summaryWritten && raceDoc?.highlights?.[0]?.quote === 'hi', JSON.stringify({ summary: raceDoc?.summary, highlights: raceDoc?.highlights }))

  armSummaryHold()
  const race2 = await page.evaluate(async () => {
    const r = await fetch('/api/import', {
      method: 'POST',
      headers: { 'x-filename': encodeURIComponent('移动摘要删除.txt'), 'content-type': 'text/plain' },
      body: '摘要删除测试内容'
    })
    return await r.json()
  })
  await Promise.race([summaryStarted, sleep(8000)])
  const race2Id = race2?.doc?.id
  await page.evaluate(async (id) => {
    await fetch('/api/doc/purge', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id })
    })
  }, race2Id)
  releaseSummaryHold()
  await sleep(500)
  const goneStatus = await page.evaluate(async (id) => (await fetch('/api/doc/' + id)).status, race2Id)
  ok('移动端摘要返回后已删文档不复活', goneStatus === 404, String(goneStatus))

  // ---------- 01 / 06 移动端读页与页图策略 ----------
  const pdfA = (await importInPage(page, 'target-a.pdf', PDF_A)).doc.id
  const pdfB = (await importInPage(page, 'target-b.pdf', PDF_B)).doc.id
  const imgA = (await importInPage(page, 'image-a.png', PNG_A)).doc.id
  const imgB = (await importInPage(page, 'image-b.png', PNG_B)).doc.id
  await page.reload({ waitUntil: 'load' })
  await page.waitForFunction(() => window.DT_LOCAL === true && document.querySelectorAll('.doc-item').length >= 4, { timeout: 20000 })
  await setPageImageMode(page, 'auto')
  await page.evaluate(() => {
    window.__dtImgCalls = 0
    if (!window.__dtPageImageOrig) {
      window.__dtPageImageOrig = window.__dtPageImage
      window.__dtPageImage = async (...args) => {
        window.__dtImgCalls++
        return window.__dtPageImageOrig(...args)
      }
    }
  })

  console.log('\n=== 01 移动端读页按目标文档取图 ===')
  try {
    await openPageDoc(page, pdfA)
    await page.waitForFunction(() => Boolean(document.querySelector('.page')), { timeout: 15000 }).catch(() => {})
    // 暂停 B 的首次文件读取，在 S.doc 已切换、B 尚未加载时请求截图。
    const reference = await page.evaluate(id => window.__dtPageImage(1, id), pdfB)
    await page.evaluate(id => {
      const original = window.DTLocal.fileUrl
      window.DTLocal.fileUrl = async target => {
        if (target === id) {
          window.DTLocal.fileUrl = original
          await new Promise(resolve => { window.releasePdfLoad = resolve })
        }
        return original(target)
      }
    }, pdfB)
    await openPageDoc(page, pdfB)
    await page.waitForFunction(() => Boolean(window.releasePdfLoad))
    const during = await page.evaluate(async id => {
      try { return await window.__dtPageImage(1, id) } finally { window.releasePdfLoad() }
    }, pdfB)
    ok('B 加载中不复用 A 的 PDF 实例', Boolean(reference) && during === reference)
    await openPageDoc(page, pdfA)
    const q1 = '@GATE:m1@ [[tool:read_page:1]] 移动端错图测试'
    await page.evaluate((q) => {
      const el = document.querySelector('#q')
      el.value = q
      el.dispatchEvent(new Event('input', { bubbles: true }))
      document.querySelector('#btn-send').click()
    }, q1)
    ok('错图用例请求到达模型并暂停', await waitMobileGate('m1'))
    await openPageDoc(page, pdfB)
    releaseMobileGate('m1')
    const toolBodyReady = await waitFor(() => streamBodies.some((b) => (b.messages || []).some((m) => m.role === 'tool')), 12000)
    ok('工具调用后的第二轮请求已发出', toolBodyReady)
    const toolBody = [...streamBodies].reverse().find((b) => (b.messages || []).some((m) => m.role === 'tool'))
    const toolParts = (toolBody?.messages || []).flatMap((m) => (Array.isArray(m.content) ? m.content : []))
    const toolImgs = toolParts.filter((p) => p.type === 'image_url').map((p) => p.image_url?.url)
    const expectedA = await page.evaluate(async (id) => await window.__dtPageImage(1, id), pdfA)
    const expectedB = await page.evaluate(async (id) => await window.__dtPageImage(1, id), pdfB)
    ok('目标 A 的 PDF 可正常渲染', typeof expectedA === 'string' && expectedA.startsWith('data:image/'))
    ok('A/B 两张页图字节不同', Boolean(expectedA && expectedB && expectedA !== expectedB))
    ok('工具结果给 A 发送的是 A 的图', toolImgs.length >= 1 && toolImgs[toolImgs.length - 1] === expectedA, `imgs=${toolImgs.length}`)
  } catch (e) {
    ok('01 异常：' + (e?.message || e), false, e?.stack)
  }

  console.log('\n=== 06 移动端页图策略 ===')
  try {
    const imgAB64 = PNG_A.toString('base64')
    const imgBB64 = PNG_B.toString('base64')
    const lastToolBody = () => [...streamBodies].reverse().find((b) => (b.messages || []).some((m) => m.role === 'tool'))

    const multi = await PDFDocument.create()
    for (const label of ['one', 'two', 'three']) multi.addPage([360, 180]).drawText(label, { x: 20, y: 90 })
    const multiId = (await importInPage(page, 'multi.pdf', Buffer.from(await multi.save()))).doc.id
    const expected = await page.evaluate(async id => [
      await window.__dtPageImage(1, id), await window.__dtPageImage(2, id)
    ], multiId)
    for (const mode of ['never', 'auto', 'always']) {
      await setPageImageMode(page, mode)
      const start = streamBodies.length
      await askLocalApi(page, { docId: multiId, question: '多页 ' + mode + ' [[tool:read_pages:3]]' })
      const follow = streamBodies.slice(start).find(b => b.messages.some(m => m.role === 'tool'))
      const urls = (follow?.messages || []).flatMap(m => Array.isArray(m.content) ? m.content : [])
        .filter(p => p.type === 'image_url').map(p => p.image_url.url)
      ok(mode + ' 多页图顺序和总额度', !!follow && (mode === 'never' ? urls.length === 0 :
        urls.length === 3 && urls[1] === expected[0] && urls[2] === expected[1]), String(urls.length))
    }

    // never：PDF/图片首问、普通图片、强制取图、用户主动附图
    await setPageImageMode(page, 'never')
    let before = streamBodies.length
    let r = await askLocalApi(page, { docId: pdfA, question: 'never PDF 普通问题', anchor: { kind: 'doc', page: 1, quote: '' } })
    ok('never：PDF 首问不附带页图', r.status === 200 && !JSON.stringify(streamBodies[before] || {}).includes('image_url'))
    before = streamBodies.length
    r = await askLocalApi(page, { docId: imgA, question: 'never 图片普通问题', anchor: { kind: 'doc', page: 1, quote: '' } })
    ok('never：图片首问不自动附图', r.status === 200 && !JSON.stringify(streamBodies[before] || {}).includes('image_url'))
    before = streamBodies.length
    await page.evaluate(() => {
      window.__dtImgCalls = 0
    })
    r = await askLocalApi(page, { docId: imgA, question: 'never 强制取图 [[tool:read_page_image:1]]', anchor: { kind: 'doc', page: 1, quote: '' } })
    const neverFirst = streamBodies[before] || {}
    const neverSpecs = (neverFirst.tools || []).map((t) => t.function?.name || t.name)
    const neverSystem = neverFirst.messages?.find((m) => m.role === 'system')?.content || ''
    ok('never：不声明 read_page_image', !neverSpecs.includes('read_page_image'), JSON.stringify(neverSpecs))
    ok('never：提示词不出现 read_page_image', !String(neverSystem).includes('read_page_image'))
    ok('never：强制取图每轮都没有图片块', !streamBodies.slice(before).some((b) => JSON.stringify(b).includes('image_url')))
    ok('never：强制取图没有触发页图渲染', (await page.evaluate(() => window.__dtImgCalls)) === 0)
    const neverTool = [...(streamBodies[before + 1]?.messages || [])].reverse().find((m) => m.role === 'tool')
    ok('never：强制取图返回禁用文本', String(neverTool?.content || '').includes('已禁用页图'), String(neverTool?.content || '').slice(0, 80))
    before = streamBodies.length
    await askLocalApi(page, {
      docId: imgA,
      question: 'never 用户手贴图',
      anchor: { kind: 'doc', page: 1, quote: '' },
      image: 'data:image/png;base64,' + imgAB64
    })
    ok('never：用户主动附图仍保留', JSON.stringify(streamBodies[before] || {}).includes(imgAB64))

    // auto：图片/PDF 首问取图，显式工具可用
    await setPageImageMode(page, 'auto')
    before = streamBodies.length
    r = await askLocalApi(page, { docId: imgA, question: 'auto 图片首问', anchor: { kind: 'doc', page: 1, quote: '' } })
    const autoImgBody = streamBodies[before] || {}
    const autoSpecs = (autoImgBody.tools || []).map((t) => t.function?.name || t.name)
    ok('auto：图片首问携带正确图片', JSON.stringify(autoImgBody).includes(imgAB64) && !JSON.stringify(autoImgBody).includes(imgBB64))
    ok('auto：声明 read_page_image', autoSpecs.includes('read_page_image'), JSON.stringify(autoSpecs))
    before = streamBodies.length
    await askLocalApi(page, { docId: pdfA, question: 'auto PDF 首问', anchor: { kind: 'doc', page: 1, quote: '' } })
    ok('auto：PDF 首问携带页图', JSON.stringify(streamBodies[before] || {}).includes('image_url'))
    before = streamBodies.length
    await askLocalApi(page, { docId: imgA, question: 'auto 显式取图 [[tool:read_page_image:1]]', anchor: { kind: 'doc', page: 1, quote: '' } })
    const explicitBody = lastToolBody()
    const explicitTool = [...(explicitBody?.messages || [])].reverse().find((m) => m.role === 'tool')
    ok('auto：显式取图返回图片文档截图', String(explicitTool?.content || '').includes('截图如下') && JSON.stringify(explicitBody).includes(imgAB64))

    // always：PDF/图片续写携带正确图片
    await setPageImageMode(page, 'always')
    before = streamBodies.length
    r = await askLocalApi(page, { docId: imgA, question: 'always 图片续写源', anchor: { kind: 'doc', page: 1, quote: '' } })
    ok('always：图片首问携带图片', JSON.stringify(streamBodies[before] || {}).includes(imgAB64))
    const nodeId = r.node?.id
    ok('always：拿到图片文档节点', Boolean(nodeId))
    const resumeBefore = streamBodies.length
    await askLocalApi(page, { docId: imgA, nodeId }, '/api/ask/resume')
    const resumeBody = streamBodies[resumeBefore] || {}
    ok('always：图片文档续写也携带正确图片', JSON.stringify(resumeBody).includes(imgAB64) && !JSON.stringify(resumeBody).includes(imgBB64))
    await setPageImageMode(page, 'auto')
  } catch (e) {
    ok('06 异常：' + (e?.message || e), false, e?.stack)
  }

  console.log('\n=== 02 移动端流式写回不覆盖并发编辑 ===')
  try {
    const docW1 = (await importInPage(page, 'tree-write-1.txt', Buffer.from('树写回测试一'))).doc.id
    const docW2 = (await importInPage(page, 'tree-write-2.txt', Buffer.from('树写回测试二'))).doc.id
    const getTreeInPage = (p, docId) =>
      p.evaluate(async (docId) => (await (await fetch('/api/doc/' + docId)).json()).tree, docId)
    const seedTree = (p, docId, fn) =>
      p.evaluate(
        async ({ docId, src }) => {
          const db = await import('/src/db.js')
          await db.updateTree(docId, new Function('tree', src))
        },
        { docId, src: fn }
      )

    // 预置 X/Y，发起 Z；模型暂停时删 X、改 Y 标题
    await seedTree(page, docW1, "tree.nodes.x1={id:'x1',docId:'" + docW1 + "',answer:'X',createdAt:1};tree.nodes.y1={id:'y1',docId:'" + docW1 + "',answer:'Y',createdAt:2};return tree")
    await startLocalRequest(page, 'tw1', '/api/ask', { docId: docW1, question: '@GATE:p1@ 并发写入测试', anchor: { kind: 'doc', page: 1, quote: '' } })
    ok('并发写用例 Z 已暂停在模型', await waitMobileGate('p1'))
    let treeW = await getTreeInPage(page, docW1)
    const z1 = Object.values(treeW.nodes).find((n) => String(n.question || '').includes('并发写入测试'))
    ok('并发写用例新节点已写入', Boolean(z1))
    await page.evaluate(async ({ docId }) => {
      await fetch('/api/node/delete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ docId, nodeId: 'x1' })
      })
    }, { docId: docW1 })
    await seedTree(page, docW1, "tree.nodes.y1.short='新标题';tree.nodes.y1.shortV=2;return tree")
    releaseMobileGate('p1')
    await awaitLocalRequest(page, 'tw1')
    treeW = await getTreeInPage(page, docW1)
    ok('并发编辑后 X 不复活', !treeW.nodes.x1, JSON.stringify(Object.keys(treeW.nodes)))
    ok('并发编辑后 Y 标题保留', treeW.nodes.y1?.short === '新标题' && treeW.nodes.y1?.shortV === 2, JSON.stringify(treeW.nodes.y1))
    ok('并发编辑后 Z 回答完整', String(treeW.nodes[z1.id]?.answer || '').includes('模拟回答'), JSON.stringify(treeW.nodes[z1.id]))

    // 删除 Z 本身：完成时不得重建节点
    await startLocalRequest(page, 'tw2', '/api/ask', { docId: docW1, question: '@GATE:p2@ 删除当前回答', anchor: { kind: 'doc', page: 1, quote: '' } })
    ok('删除 Z 用例已暂停在模型', await waitMobileGate('p2'))
    treeW = await getTreeInPage(page, docW1)
    const z2 = Object.values(treeW.nodes).find((n) => String(n.question || '').includes('删除当前回答'))
    await page.evaluate(async ({ docId, nodeId }) => {
      await fetch('/api/node/delete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ docId, nodeId })
      })
    }, { docId: docW1, nodeId: z2?.id })
    releaseMobileGate('p2')
    await awaitLocalRequest(page, 'tw2')
    treeW = await getTreeInPage(page, docW1)
    ok('删除当前回答后完成事件不重建节点', Boolean(z2) && !treeW.nodes[z2.id], JSON.stringify(Object.keys(treeW.nodes)))

    // 续写期间修改标题
    await seedTree(page, docW1, "tree.nodes.r1={id:'r1',docId:'" + docW1 + "',question:'@GATE:p3@ 续写测试',answer:'已有',stopped:true,createdAt:50};return tree")
    await startLocalRequest(page, 'tw3', '/api/ask/resume', { docId: docW1, nodeId: 'r1' })
    ok('续写用例已暂停在模型', await waitMobileGate('p3'))
    await seedTree(page, docW1, "tree.nodes.r1.short='保留标题';tree.nodes.r1.shortV=2;return tree")
    releaseMobileGate('p3')
    await awaitLocalRequest(page, 'tw3')
    treeW = await getTreeInPage(page, docW1)
    ok('续写期间修改的标题保留', treeW.nodes.r1?.short === '保留标题' && treeW.nodes.r1?.shortV === 2, JSON.stringify(treeW.nodes.r1))
    ok('续写内容写回节点', String(treeW.nodes.r1?.answer || '').includes('模拟回答') && String(treeW.nodes.r1?.answer || '').includes('已有'), JSON.stringify(treeW.nodes.r1))

    // 两个标签页同时写入同一棵树
    const page2 = await ctx.newPage()
    await page2.goto(STATIC_BASE + '/', { waitUntil: 'load' })
    await page2.waitForFunction(() => window.DT_LOCAL === true, { timeout: 20000 })
    await startLocalRequest(page, 'twA', '/api/ask', { docId: docW2, question: '@GATE:p7@ 双标签 A', anchor: { kind: 'doc', page: 1, quote: '' } })
    await startLocalRequest(page2, 'twB', '/api/ask', { docId: docW2, question: '@GATE:p8@ 双标签 B', anchor: { kind: 'doc', page: 1, quote: '' } })
    const g7 = await waitMobileGate('p7')
    const g8 = await waitMobileGate('p8')
    ok('两标签页请求都已暂停', g7 && g8)
    releaseMobileGate('p7')
    releaseMobileGate('p8')
    await awaitLocalRequest(page, 'twA')
    await awaitLocalRequest(page2, 'twB')
    const treeW2 = await getTreeInPage(page, docW2)
    const qs = Object.values(treeW2.nodes).map((n) => n.question)
    ok('两标签页写入都保留', qs.some((q) => q.includes('双标签 A')) && qs.some((q) => q.includes('双标签 B')), JSON.stringify(qs))
    await page2.close()

    // 回答进行中把文档移入另一个组
    const docM = (await importInPage(page, 'move-doc.txt', Buffer.from('移动文档'))).doc.id
    const docK1 = (await importInPage(page, 'group-k1.txt', Buffer.from('组K一'))).doc.id
    const docK2 = (await importInPage(page, 'group-k2.txt', Buffer.from('组K二'))).doc.id
    const groupK = await page.evaluate(async ({ k1, k2 }) => {
      const r = await fetch('/api/group', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: '移动组K', docIds: [k1, k2] })
      })
      return (await r.json()).group
    }, { k1: docK1, k2: docK2 })
    await startLocalRequest(page, 'twMove', '/api/ask', { docId: docM, question: '@GATE:p9@ 回答中移组', anchor: { kind: 'doc', page: 1, quote: '' } })
    ok('移组用例回答已暂停在模型', await waitMobileGate('p9'))
    const beforeMove = await getTreeInPage(page, docM)
    const zM = Object.values(beforeMove.nodes).find((n) => String(n.question || '').includes('回答中移组'))
    const moveRes = await page.evaluate(async ({ groupId, docM }) => {
      const r = await fetch('/api/group/update', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: groupId, add: [docM] })
      })
      return await r.json()
    }, { groupId: groupK.id, docM })
    releaseMobileGate('p9')
    await awaitLocalRequest(page, 'twMove')
    const movedTree = await getTreeInPage(page, docM)
    ok('回答中移组请求成功', Boolean(moveRes.group) && moveRes.group.id === groupK.id, JSON.stringify(moveRes))
    ok('回答中移组后回答仍在目标组树', String(movedTree.nodes[zM?.id]?.answer || '').includes('模拟回答'), JSON.stringify(movedTree.nodes[zM?.id]))
    ok('移组后文档归属目标组', (await page.evaluate(async () => (await (await fetch('/api/state')).json()).docs)).find((d) => d.id === docM)?.groupId === groupK.id)
  } catch (e) {
    ok('02 异常：' + (e?.message || e), false, e?.stack)
  }

  const checks = await page.evaluate(async () => {
    const db = await import('/src/db.js')
    const post = (url, body) => fetch(url, { method: 'POST', body: JSON.stringify(body) })
    const create = docIds => post('/api/group', { docIds })
    const [a,b,c,d] = ['fa0001','fa0002','fa0003','fa0004']
    const save = (id, answer) => db.saveTree(id, { nodes: { same: { id: 'same', docId: a, answer } } })
    await save(a, 'new')
    await save(b, 'old')
    const conflict = await create([a,b])
    const group = (await (await create([a,c,d])).json()).group
    const update = body => post('/api/group/update', { id: group.id, ...body })
    const invalid = await update({ remove: [b] })
    const mixed = await update({ remove: [c], add: [b] })
    const unchanged = (await db.getTree(b)).nodes.same?.answer === 'old' &&
      !(await db.getTree(c)).nodes.same && (await db.getTree('group:' + group.id)).nodes.same.answer === 'new'
    await save(b, 'new')
    const equal = await update({ add: [b] })
    const nodes = {}
    for (let i = 0; i < 80; i++) nodes[i] = {id:String(i), docId:i === 79 ? a : b, parentId:i ? String(i-1) : null}
    await db.saveTree('group:' + group.id, { nodes })
    const moved = await create([a, 'fa0005'])
    const tree = await db.getTree('group:' + (await moved.json()).group.id)
    return { conflict: conflict.status, invalid: invalid.status, mixed: mixed.status, unchanged,
      equal: equal.ok, depth: Object.keys(tree.nodes).length }
  })
  ok('建组与追加冲突均返回 409', checks.conflict === 409 && checks.mixed === 409)
  ok('拒绝移出非成员，冲突时没有提前写入', checks.invalid === 409 && checks.unchanged)
  ok('相同副本可合并', checks.equal)
  ok('移动端迁移保留 80 层祖先', checks.depth === 80)

  console.log('\n=== 12 移动端知识库 ===')
  try {
    const kbA = (await importInPage(page, 'kb-a.txt', Buffer.from('移动知识库 A 的资料'))).doc.id
    const kbB = (await importInPage(page, 'kb-b.txt', Buffer.from('移动知识库 B 的资料'))).doc.id
    const kbC = (await importInPage(page, 'kb-host.txt', Buffer.from('移动知识库宿主文档'))).doc.id
    const kbD = (await importInPage(page, 'kb-target-1.txt', Buffer.from('移动知识库目标组一'))).doc.id
    const kbE = (await importInPage(page, 'kb-target-2.txt', Buffer.from('移动知识库目标组二'))).doc.id
    const kbGroup = await page.evaluate(async ({ a, b }) => {
      const r = await fetch('/api/group', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ docIds: [a, b] })
      })
      return (await r.json()).group
    }, { a: kbD, b: kbE })

    const setC = await page.evaluate(async ({ target, ids }) => {
      const r = await fetch('/api/knowledge/set', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ docId: target, docIds: ids })
      })
      return { status: r.status, json: await r.json() }
    }, { target: kbC, ids: [kbA, kbB] })
    const st = await page.evaluate(async () => await (await fetch('/api/state')).json())
    const docC1 = st.docs.find((d) => d.id === kbC)
    ok('移动端为目标文档设置知识库', setC.status === 200 && docC1?.knowledge?.length === 2 && docC1.knowledge.includes(kbA) && docC1.knowledge.includes(kbB), JSON.stringify(docC1?.knowledge))
    ok('移动端来源文档仍是普通文档', st.docs.filter((d) => [kbA, kbB].includes(d.id)).every((d) => !d.groupId && (d.knowledge || []).length === 0))

    const beforeAsk = streamBodies.length
    await askLocalApi(page, { docId: kbC, question: '移动端知识库提示词测试', anchor: { kind: 'doc', page: 1, quote: '' } })
    const kbBody = streamBodies.slice(beforeAsk).find((b) => JSON.stringify(b).includes('【知识库'))
    ok('移动端提问提示词包含知识库标题', Boolean(kbBody) && JSON.stringify(kbBody).includes('kb-a') && JSON.stringify(kbBody).includes('kb-b'), kbBody ? 'ok' : 'missing')

    const rem = await page.evaluate(async ({ target, id }) => {
      const r = await fetch('/api/knowledge/remove', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ docId: target, id })
      })
      return { status: r.status, json: await r.json() }
    }, { target: kbC, id: kbA })
    const st2 = await page.evaluate(async () => await (await fetch('/api/state')).json())
    const docC2 = st2.docs.find((d) => d.id === kbC)
    ok('移动端移出一个知识库来源', rem.status === 200 && !docC2.knowledge.includes(kbA) && docC2.knowledge.includes(kbB), JSON.stringify(docC2.knowledge))

    await page.evaluate(async (id) => {
      await fetch('/api/doc/purge', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id })
      })
    }, kbB)
    const st3 = await page.evaluate(async () => await (await fetch('/api/state')).json())
    ok('移动端彻底删除来源文档后同步移出知识库', !(st3.docs.find((d) => d.id === kbC)?.knowledge || []).includes(kbB))

    const setGroup = await page.evaluate(async ({ target, ids }) => {
      const r = await fetch('/api/knowledge/set', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ docId: target, docIds: ids })
      })
      return { status: r.status, json: await r.json() }
    }, { target: kbD, ids: [kbA] })
    const st4 = await page.evaluate(async () => await (await fetch('/api/state')).json())
    const groupStill = st4.groups.find((g) => g.id === kbGroup.id)
    ok('移动端组内设置知识库不拆组', setGroup.status === 200 && Boolean(groupStill))
    ok('移动端组内所有文档共用同一知识库', groupStill.docIds.every((id) => (st4.docs.find((d) => d.id === id)?.knowledge || []).includes(kbA)), JSON.stringify(groupStill.docIds.map((id) => st4.docs.find((d) => d.id === id)?.knowledge)))

    // 知识库扫描图片：作为来源加入后自动 OCR 写回页面文字
    const ocrId = 'ab12001'
    await page.evaluate(async (id) => {
      const db = await import('/src/db.js')
      const bin = atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=')
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      await db.saveFile(id, new Blob([bytes], { type: 'image/png' }), '.png')
      await db.saveDoc({
        id,
        title: '移动扫描知识库',
        filename: 'scan.png',
        kind: 'image',
        ext: '.png',
        pages: [{ no: 1, text: '' }],
        summary: '扫描摘要',
        hash: 'mobile-ocr',
        hidden: false,
        bytes: bytes.length,
        createdAt: Date.now(),
        updatedAt: Date.now()
      })
    }, ocrId)
    const ocrSet = await page.evaluate(async ({ target, id }) => {
      const r = await fetch('/api/knowledge/set', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ docId: target, docIds: [id] })
      })
      return { status: r.status, json: await r.json() }
    }, { target: kbC, id: ocrId })
    ok('移动端扫描图片作为知识库来源', ocrSet.status === 200 && ocrSet.json.knowledge.includes(ocrId), JSON.stringify(ocrSet.json))
    let ocrDoc = null
    for (let i = 0; i < 150; i++) {
      ocrDoc = await page.evaluate(async (id) => {
        const db = await import('/src/db.js')
        return await db.getDoc(id)
      }, ocrId)
      if (ocrDoc?.pages?.[0]?.ocr) break
      await sleep(20)
    }
    ok('移动端知识库扫描图片自动 OCR 写回', ocrDoc?.pages?.[0]?.ocr === true && String(ocrDoc.pages[0].text).includes('模拟回答'), JSON.stringify(ocrDoc?.pages?.[0]))
    const ocrState = await page.evaluate(async () => await (await fetch('/api/state')).json())
    ok('移动端 OCR 状态可查询', ocrState.ocr.some((x) => x.docId === ocrId && x.status === 'done'), JSON.stringify(ocrState.ocr))
    await page.evaluate(async (target) => {
      await fetch('/api/knowledge/remove', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ docId: target, clear: true })
      })
    }, kbC)
  } catch (e) {
    ok('12 异常：' + (e?.message || e), false, e?.stack)
  }
  await ctx.close()
}

// 子路径部署
{
  const { ctx, page, errors, badScripts } = await bootAndImport(STATIC_BASE + '/sub/')
  ok('子路径主程序加载成功', await page.evaluate(() => Boolean(window.DT_LOCAL && document.querySelector('#btn-send'))))
  ok('子路径没有关键脚本 4xx/5xx', badScripts.length === 0, badScripts.slice(0, 5).join(' | '))
  ok('子路径导入成功', (await page.$$eval('.doc-item', (els) => els.length)) === 1)
  ok('子路径没有未捕获 JS 错误', errors.length === 0, errors.slice(0, 5).join(' | '))
  await ctx.close()
}

async function cacheState(page) {
  return page.evaluate(async () => {
    const reg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((r) => setTimeout(() => r(null), 8000))
    ])
    // ready 可能在 activate 的 waitUntil 完成前返回。
    const worker = reg?.active
    if (worker?.state === 'activating') {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('等待 SW 激活超时')), 8000)
        worker.addEventListener('statechange', () => {
          clearTimeout(timer)
          if (worker.state === 'activated') resolve()
          else reject(new Error('SW 激活失败：' + worker.state))
        }, { once: true })
      })
    }
    const keys = await caches.keys()
    const read = async (name, key) => {
      if (!(await caches.has(name))) return ''
      const c = await caches.open(name)
      const r = await c.match(key)
      return r ? await r.text() : ''
    }
    return {
      ok: Boolean(reg?.active),
      keys,
      other: await read('other-app', '/other-app-marker'),
      root: await read('doctree-v4', '/current-v4-marker')
    }
  })
}

// 旧版本缓存种子：SW 激活后只清本应用旧缓存
{
  const { ctx, page } = await newMobilePage({ seedOldCache: true })
  await page.goto(STATIC_BASE + '/', { waitUntil: 'load' })
  await page.waitForFunction(() => window.DT_LOCAL === true, { timeout: 20000 })
  const sw = await cacheState(page)
  ok('旧缓存升级后清掉 doctree-v3', sw.ok && sw.keys.includes('doctree-v4') && !sw.keys.includes('doctree-v3'), JSON.stringify(sw.keys))
  ok('升级保留其他应用缓存', sw.other === 'keep-me', JSON.stringify(sw))
  ok('升级不清当前版本缓存', sw.root === 'v4-marker', JSON.stringify(sw))
  await ctx.close()
}

// 同源子路径：缓存名按注册作用域隔离，不互相清理
{
  const { ctx, page } = await newMobilePage()
  await page.goto(STATIC_BASE + '/sub/manifest.webmanifest', { waitUntil: 'load' })
  await page.evaluate(async () => {
    const other = await caches.open('other-app')
    await other.put('/other-app-marker', new Response('keep-me'))
    const root = await caches.open('doctree-v4')
    await root.put('/current-v4-marker', new Response('root-v4'))
  })
  await page.goto(STATIC_BASE + '/sub/', { waitUntil: 'load' })
  await page.waitForFunction(() => window.DT_LOCAL === true, { timeout: 20000 })
  const sw = await cacheState(page)
  ok('子路径使用带作用域的缓存名', sw.ok && sw.keys.includes('doctree-%2Fsub-v4'), JSON.stringify(sw.keys))
  ok('子路径激活不清根路径缓存', sw.keys.includes('doctree-v4') && sw.root === 'root-v4', JSON.stringify(sw))
  ok('子路径激活不清其他应用缓存', sw.other === 'keep-me', JSON.stringify(sw))
  await ctx.close()
}

ok('模拟模型确实收到过请求', llmRequests > 0, String(llmRequests))
await browser.close()
mock.close()
staticServer.close()
await fsp.rm(tmpTxt, { force: true }).catch(() => {})

console.log(`\n=== 移动 Web 测试结果 ===\n通过 ${pass} 项，失败 ${fails.length} 项`)
if (fails.length) {
  console.log(fails.join('\n'))
  process.exitCode = 1
}
setTimeout(() => process.exit(process.exitCode || 0), 200)
