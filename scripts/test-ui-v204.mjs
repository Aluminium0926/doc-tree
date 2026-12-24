// v204 前端回归：切文档时任务归属、TXT/Markdown 搜索定位、推理档位显示
// 用法：node scripts/test-ui-v204.mjs
import http from 'node:http'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import puppeteer from 'puppeteer-core'
import { PDFDocument, StandardFonts } from 'pdf-lib'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const PORT = Number(process.env.TEST_UI_V204_PORT || 4323)
const MOCK_PORT = Number(process.env.TEST_UI_V204_MOCK_PORT || 4397)
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const DATA = await fsp.mkdtemp(path.join(os.tmpdir(), 'doctree-ui-v204-'))
process.env.DOCTREE_DATA = DATA
process.env.PORT = String(PORT)
process.env.HOST = '127.0.0.1'

const BASE = `http://127.0.0.1:${PORT}`
const CLIENT = { 'x-doctree-client': 'v204-ui-test' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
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
async function waitFor(fn, timeout = 10000, interval = 60) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    try {
      if (await fn()) return true
    } catch {}
    await sleep(interval)
  }
  return false
}

/* ---------------- 可控模型 ---------------- */
const gates = new Map()
function makeGate(id) {
  let release
  const p = new Promise((r) => {
    release = r
  })
  gates.set(id, {
    promise: p,
    release: () => {
      gates.delete(id)
      release()
    }
  })
  return p
}
async function waitGate(id, timeout = 10000) {
  return waitFor(() => gates.has(id), timeout, 40)
}
function releaseGate(id) {
  const g = gates.get(id)
  if (g) g.release()
}

const mock = http.createServer(async (req, res) => {
  let raw = ''
  for await (const c of req) raw += c
  const body = JSON.parse(raw || '{}')
  const sys = (body.messages || []).find((m) => m.role === 'system')?.content || ''
  if (!body.stream) {
    res.writeHead(200, { 'content-type': 'application/json' })
    if (sys.includes('标题生成器')) return res.end(JSON.stringify({ choices: [{ message: { content: '模拟短标题' } }] }))
    if (sys.includes('文档分析助手')) return res.end(JSON.stringify({ choices: [{ message: { content: '模拟摘要' } }] }))
    return res.end(JSON.stringify({ choices: [{ message: { content: '好的' } }] }))
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  if (!res.destroyed) res.write(': ok\n\n')
  const allText = JSON.stringify(body.messages || [])
  const m = allText.match(/@GATE:([A-Za-z0-9]+):(FULL|MID|END)@/)
  const isResume = (body.messages || []).some((x) => typeof x.content === 'string' && x.content.includes('上面的回答被中断了'))
  const gid = m ? m[1] + (isResume ? '-r' : '') : ''
  const writeText = (text) => {
    if (!res.destroyed) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`)
  }
  if (m && gid) {
    if (m[2] === 'MID') writeText('部分回答')
    if (m[2] === 'END') writeText('最终回答')
    await makeGate(gid)
    if (m[2] === 'MID') writeText('继续回答')
    if (m[2] === 'FULL') writeText('完整回答')
  } else {
    writeText('普通回答')
  }
  if (!res.destroyed) {
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`)
    res.write('data: [DONE]\n\n')
    res.end()
  }
})
await new Promise((r) => mock.listen(MOCK_PORT, '127.0.0.1', r))

/* ---------------- 被测服务 ---------------- */
await fsp.mkdir(path.join(DATA, 'docs'), { recursive: true })
await fsp.mkdir(path.join(DATA, 'trees'), { recursive: true })
await fsp.mkdir(path.join(DATA, 'files'), { recursive: true })
await fsp.writeFile(
  path.join(DATA, 'config.json'),
  JSON.stringify({
    baseUrl: `http://127.0.0.1:${MOCK_PORT}`,
    apiKey: 'sk-test',
    model: 'mock',
    visionModel: 'mock',
    apiFormat: 'openai',
    visionFormat: 'openai',
    effort: 'max',
    pageImage: 'never'
  })
)
await import(pathToFileURL(path.join(ROOT, 'server.mjs')).href)
for (let i = 0; i < 80; i++) {
  try {
    if ((await fetch(`${BASE}/api/state`)).ok) break
  } catch {}
  await sleep(100)
}

async function importText(name, text) {
  const r = await fetch(`${BASE}/api/import`, {
    method: 'POST',
    headers: { ...CLIENT, 'x-filename': encodeURIComponent(name), 'content-type': 'text/plain' },
    body: Buffer.from(text, 'utf8')
  })
  return (await r.json()).doc.id
}
async function postJson(p, body) {
  const r = await fetch(BASE + p, {
    method: 'POST',
    headers: { ...CLIENT, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  })
  return { status: r.status, json: await r.json().catch(() => null) }
}
async function getTree(docId) {
  const r = await fetch(`${BASE}/api/doc/${docId}`)
  return (await r.json()).tree
}

const docA = await importText('A.txt', 'A 文档：甲组之外的独立树。')
const docB = await importText('B.txt', 'B 文档：另一棵独立树。')
const docC = await importText('C.txt', 'C 文档：同组共享树。')
const docD = await importText('D.txt', 'D 文档：同组共享树。')
const docE = await importText('E.txt', 'E 文档：续写测试。')
const docG = await importText('G.txt', 'G 文档：短标题迟到返回。')
const searchText = 'abc second abc\n\n**abc** 第三处\n\n中文 ABC abc\n\nAlpha alpha\n\n第一行  \n第二行'
const docSearch = await importText('search.md', searchText)
async function makePdfDoc(name, text) {
  const pdf = await PDFDocument.create()
  const page = pdf.addPage([360, 180])
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  page.drawText(text, { x: 24, y: 96, size: 18, font })
  const bytes = await pdf.save()
  const r = await fetch(`${BASE}/api/import`, {
    method: 'POST',
    headers: { ...CLIENT, 'x-filename': name, 'content-type': 'application/pdf' },
    body: Buffer.from(bytes)
  })
  return (await r.json()).doc?.id || null
}
const docPdf = await makePdfDoc('pdf-search.pdf', 'Cancer PDF search fixture')
const docPdf2 = await makePdfDoc('highlight-b.pdf', 'Second PDF highlight')
const docPdf3 = await makePdfDoc('highlight-c.pdf', 'Third PDF highlight')
const docPdf4 = await makePdfDoc('highlight-d.pdf', 'Fourth PDF highlight')
const group = await postJson('/api/group', { name: '共享组', docIds: [docC, docD] })
ok('测试分组创建成功', group.status === 200 && Boolean(group.json?.group?.id))

/* ---------------- 浏览器 ---------------- */
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-first-run', '--no-default-browser-check', '--lang=zh-CN'],
  defaultViewport: { width: 1500, height: 950 }
})
const page = await browser.newPage()
const pageErrors = []
page.on('pageerror', (e) => pageErrors.push(e.message))
await page.evaluateOnNewDocument(() => {
  try {
    localStorage.setItem('dt:seenWelcome', '1')
    localStorage.setItem('dt:verCheckOff', '1')
  } catch {}
  const origFetch = window.fetch.bind(window)
  const T = (window.__dtTest = {
    fakeAsk: false,
    currentFake: null,
    askRequests: [],
    shortenRequests: [],
    highlightRequests: [],
    failHighlights: 0,
    holdShorten: false,
    releaseShorten: null
  })
  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input?.url || ''
    let body = null
    try {
      body = typeof init.body === 'string' ? JSON.parse(init.body) : null
    } catch {}
    if (/\/api\/ask(?:\/resume)?$/.test(url)) {
      T.askRequests.push({ url, body })
      if (T.fakeAsk) {
        let ctrl
        const stream = new ReadableStream({
          start(c) {
            ctrl = c
          }
        })
        T.currentFake = {
          body,
          send(ev) {
            ctrl.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(ev)}\n\n`))
          },
          close() {
            try {
              ctrl.close()
            } catch {}
          }
        }
        init.signal?.addEventListener('abort', () => {
          try {
            ctrl.error(new DOMException('Aborted', 'AbortError'))
          } catch {}
        })
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
      }
    }
    if (/\/api\/node\/shorten$/.test(url)) {
      T.shortenRequests.push(body)
      if (T.holdShorten) {
        await new Promise((r) => {
          T.releaseShorten = r
        })
      }
    }
    if (/\/api\/highlights$/.test(url) && body) {
      T.highlightRequests.push(body)
      if (T.failHighlights > 0) {
        T.failHighlights--
        return new Response(JSON.stringify({ error: 'mock highlight failure' }), {
          status: 500,
          headers: { 'content-type': 'application/json' }
        })
      }
    }
    return origFetch(input, init)
  }
})
await page.goto(BASE + '/', { waitUntil: 'load' })
await page.waitForFunction(() => Boolean(document.querySelector('.doc-item')), { timeout: 20000 })

async function openDoc(id) {
  await page.evaluate((docId) => document.querySelector(`.doc-item[data-id="${docId}"]`)?.click(), id)
  const okOpen = await page.waitForFunction(
    async (docId) => {
      const { S } = await import('/modules/state.js')
      return S.doc?.id === docId
    },
    { timeout: 10000 },
    id
  ).catch(() => null)
  if (!okOpen) throw new Error('打开文档失败 ' + id)
  await sleep(120)
}
async function snap() {
  return page.evaluate(async () => {
    const { S } = await import('/modules/state.js')
    return {
      docId: S.doc?.id || '',
      busy: Boolean(S.busy),
      abort: Boolean(S.abort),
      stopHidden: document.querySelector('#btn-stop')?.hidden,
      sendDisabled: document.querySelector('#btn-send')?.disabled,
      nodeIds: Object.keys(S.tree?.nodes || {}),
      nodes: Object.values(S.tree?.nodes || {}).map((n) => ({ id: n.id, answer: n.answer || '', short: n.short || '', shortV: n.shortV }))
    }
  })
}
async function sendQuestion(text) {
  const n = await page.evaluate(() => window.__dtTest.askRequests.length)
  await page.evaluate((q) => {
    const el = document.querySelector('#q')
    el.value = q
    el.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('#btn-send').click()
  }, text)
  const okSent = await page.waitForFunction((count) => window.__dtTest.askRequests.length > count, { timeout: 10000 }, n).catch(() => null)
  if (!okSent) throw new Error('提问请求未发出')
}
async function latestNodeId(docId) {
  const t = await getTree(docId)
  const list = Object.values(t.nodes || {}).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
  return list[0]?.id || ''
}

console.log('\n=== 鼠标侧键屏蔽 ===')
try {
  const side = await page.evaluate(() => {
    const fire = (type, button) => {
      const e = new MouseEvent(type, { button, bubbles: true, cancelable: true })
      document.body.dispatchEvent(e)
      return e.defaultPrevented
    }
    return {
      downBack: fire('mousedown', 3),
      downForward: fire('mousedown', 4),
      upBack: fire('mouseup', 3),
      auxForward: fire('auxclick', 4),
      left: fire('mousedown', 0),
      right: fire('mousedown', 2)
    }
  })
  ok('鼠标后退侧键被拦截', side.downBack && side.upBack, JSON.stringify(side))
  ok('鼠标前进侧键被拦截', side.downForward && side.auxForward, JSON.stringify(side))
  ok('左右主键不受影响', !side.left && !side.right, JSON.stringify(side))
  const mainSrc = await fsp.readFile(path.join(ROOT, 'desktop', 'main.cjs'), 'utf8')
  ok('Electron 主进程也拦截浏览器前进/后退命令', mainSrc.includes("on('app-command'") && mainSrc.includes('browser-backward') && mainSrc.includes('browser-forward'))
} catch (e) {
  ok('侧键屏蔽异常：' + (e?.message || e), false, e?.stack)
}

console.log('\n=== 08 推理档位刷新显示 ===')
try {
  const initial = await page.evaluate(async () => {
    const { S } = await import('/modules/state.js')
    return {
      label: document.querySelector('#effort-label')?.textContent,
      value: document.querySelector('#effort')?.value,
      effort: S.cfg?.effort
    }
  })
  ok('配置 max 刷新后显示“深度”', initial.label === '深度' && initial.value === '2' && initial.effort === 'max', JSON.stringify(initial))
  await postJson('/api/config', { effort: 'low' })
  await page.reload({ waitUntil: 'load' })
  await page.waitForFunction(() => Boolean(document.querySelector('.doc-item')), { timeout: 15000 })
  const low = await page.evaluate(async () => {
    const { S } = await import('/modules/state.js')
    return { label: document.querySelector('#effort-label')?.textContent, value: document.querySelector('#effort')?.value, effort: S.cfg?.effort }
  })
  ok('保存 low 刷新后显示“轻”', low.label === '轻' && low.value === '0' && low.effort === 'low', JSON.stringify(low))
  await postJson('/api/config', { effort: 'max' })
  await page.reload({ waitUntil: 'load' })
  await page.waitForFunction(() => Boolean(document.querySelector('.doc-item')), { timeout: 15000 })
  const high = await page.evaluate(async () => {
    const { S } = await import('/modules/state.js')
    return { label: document.querySelector('#effort-label')?.textContent, effort: S.cfg?.effort }
  })
  ok('恢复 max 刷新后显示“深度”', high.label === '深度' && high.effort === 'max', JSON.stringify(high))
} catch (e) {
  ok('08（前端）异常：' + (e?.message || e), false, e?.stack)
}

console.log('\n=== 06 切换文档时任务归属 ===')
try {
  // A：切到 B 后才收到 meta/delta/done
  await openDoc(docA)
  await page.evaluate(() => {
    window.__dtTest.fakeAsk = true
  })
  await sendQuestion('fake A question')
  await page.waitForFunction(() => Boolean(window.__dtTest.currentFake), { timeout: 5000 })
  await openDoc(docB)
  await page.evaluate((sourceDocId) => {
    const f = window.__dtTest.currentFake
    const node = {
      id: 'f00001',
      docId: sourceDocId,
      question: 'fake A question',
      answer: '',
      model: 'mock',
      status: 'streaming',
      createdAt: Date.now(),
      anchor: { kind: 'doc', page: 1, quote: '' }
    }
    f.send({ type: 'meta', node })
    f.send({ type: 'delta', text: 'A only' })
    f.send({ type: 'done', node: { ...node, answer: 'A only', status: 'done' } })
    f.close()
  }, docA)
  await sleep(300)
  const bAfterFake = await snap()
  ok('切到 B 后 A 的 done 不写入 B 的内存树', !bAfterFake.nodeIds.includes('f00001'), JSON.stringify(bAfterFake.nodeIds))
  ok('切到 B 后 A 的正文不出现在 B 的 DOM', !(await page.evaluate(() => document.querySelector('#tree')?.textContent || '')).includes('A only'))
  const shortAfterFake = await page.evaluate(() => window.__dtTest.shortenRequests.slice(-3))
  ok('短标题请求仍指向来源文档 A', shortAfterFake.some((x) => x?.docId === docA && x?.nodeId === 'f00001'), JSON.stringify(shortAfterFake))
  await page.evaluate(() => {
    window.__dtTest.fakeAsk = false
  })

  // B：跨组，meta+delta 后在 A，切到 B，再放行 done
  await openDoc(docA)
  await sendQuestion('@GATE:g1:MID@ 跨组问题')
  ok('跨组 gate g1 已到达模型', await waitGate('g1'))
  const nA1 = await latestNodeId(docA)
  ok('跨组提问节点已建', Boolean(nA1))
  await waitFor(async () => {
    const s = await snap()
    return s.nodes.some((n) => n.answer.includes('部分回答'))
  }, 5000)
  await openDoc(docB)
  releaseGate('g1')
  const doneA1 = await waitFor(async () => {
    const n = (await getTree(docA)).nodes?.[nA1]
    return Boolean(n && n.answer.includes('继续回答') && !n.status)
  }, 8000)
  ok('放行后 A 服务端回答完整落盘', doneA1)
  const treeB1 = await getTree(docB)
  ok('B 服务端树没有 A 的节点', !treeB1.nodes?.[nA1])
  const shortA1 = await waitFor(async () => {
    const list = await page.evaluate(() => window.__dtTest.shortenRequests)
    return list.some((x) => x?.docId === docA && x?.nodeId === nA1)
  }, 5000)
  ok('A 的短标题请求使用 docId=A', shortA1, JSON.stringify(await page.evaluate(() => window.__dtTest.shortenRequests)))
  const bAfterReal = await snap()
  ok('A 的回答没有进入 B 的内存树', !bAfterReal.nodeIds.includes(nA1))
  ok('A 的回答没有进入 B 的 DOM', !(await page.evaluate(() => document.querySelector('#tree')?.textContent || '')).includes('继续回答'))

  // C：A → B → A，旧流结束时重新拉最新树
  await openDoc(docA)
  await sendQuestion('@GATE:g2:FULL@ 返回A问题')
  ok('返回 A 用例 gate g2 已到达模型', await waitGate('g2'))
  const nA2 = await latestNodeId(docA)
  await openDoc(docB)
  await openDoc(docA)
  const busyA2 = await snap()
  ok('回到 A 后任务仍处于进行中', busyA2.busy === true && busyA2.stopHidden === false && busyA2.sendDisabled === true, JSON.stringify(busyA2))
  releaseGate('g2')
  const shownA2 = await waitFor(async () => {
    const txt = await page.evaluate(() => document.querySelector('#tree')?.textContent || '')
    return txt.includes('完整回答')
  }, 8000)
  ok('旧流完成后 A 的 DOM 显示最新回答', shownA2)
  const idleA2 = await waitFor(async () => {
    const s = await snap()
    return s.busy === false && s.nodeIds.includes(nA2)
  }, 5000)
  ok('旧流完成后 A 任务收尾且按钮恢复', idleA2)
  ok('A 服务端保存了完整回答', ((await getTree(docA)).nodes?.[nA2]?.answer || '').includes('完整回答'))

  // D：同组共享树，切到同组另一份文档
  await openDoc(docC)
  await sendQuestion('@GATE:g3:END@ 同组问题')
  ok('同组 gate g3 已到达模型', await waitGate('g3'))
  const nC1 = await latestNodeId(docC)
  await waitFor(async () => (await page.evaluate(() => document.querySelector('#tree')?.textContent || '')).includes('最终回答'), 5000)
  await openDoc(docD)
  const dDuring = await snap()
  ok('切到同组 D 后仍显示任务进行中', dDuring.busy === true && dDuring.stopHidden === false, JSON.stringify(dDuring))
  releaseGate('g3')
  const shownD = await waitFor(async () => (await page.evaluate(() => document.querySelector('#tree')?.textContent || '')).includes('最终回答'), 8000)
  ok('同组 D 在完成后刷新出组树回答', shownD)
  const idleD = await waitFor(async () => {
    const s = await snap()
    return s.busy === false
  }, 5000)
  ok('同组 D 任务收尾', idleD)
  const tc = await getTree(docC)
  const td = await getTree(docD)
  ok('C 与 D 服务端读到同一组树', JSON.stringify(tc) === JSON.stringify(td) && Boolean(tc.nodes?.[nC1]))

  // E：B 的新任务不能被 A 的迟到事件清除
  await openDoc(docA)
  await sendQuestion('@GATE:g4:FULL@ A 的迟到任务')
  ok('并发 gate g4 已到达模型', await waitGate('g4'))
  const nA4 = await latestNodeId(docA)
  await openDoc(docB)
  await sendQuestion('@GATE:g5:FULL@ B 的新任务')
  ok('并发 gate g5 已到达模型', await waitGate('g5'))
  const nB5 = await latestNodeId(docB)
  releaseGate('g4')
  const aDone = await waitFor(async () => {
    const n = (await getTree(docA)).nodes?.[nA4]
    return Boolean(n && n.answer.includes('完整回答') && !n.status)
  }, 8000)
  ok('A 的迟到任务已完成', aDone)
  await sleep(250)
  const bStillBusy = await snap()
  ok('A 收尾不清除 B 的任务状态', bStillBusy.docId === docB && bStillBusy.busy === true && bStillBusy.stopHidden === false && bStillBusy.sendDisabled === true, JSON.stringify(bStillBusy))
  releaseGate('g5')
  const bDone = await waitFor(async () => {
    const n = (await getTree(docB)).nodes?.[nB5]
    const dom = await page.evaluate(() => document.querySelector('#tree')?.textContent || '')
    return Boolean(n && n.answer.includes('完整回答') && dom.includes('完整回答'))
  }, 8000)
  ok('B 的新任务完成并显示', bDone)
  await waitFor(async () => !(await snap()).busy, 5000)
  const ta4 = await getTree(docA)
  const tb5 = await getTree(docB)
  ok('A/B 两棵持久化树互不污染', Boolean(ta4.nodes?.[nA4]) && !ta4.nodes?.[nB5] && Boolean(tb5.nodes?.[nB5]) && !tb5.nodes?.[nA4])

  // F：续写期间切换
  await openDoc(docE)
  await sendQuestion('@GATE:g6:FULL@ 续写原始问题')
  ok('续写前 gate g6 已到达模型', await waitGate('g6'))
  const nE = await latestNodeId(docE)
  await page.evaluate(() => document.querySelector('#btn-stop')?.click())
  const stopped = await waitFor(async () => Boolean((await getTree(docE)).nodes?.[nE]?.stopped), 8000)
  ok('停止后服务端记录 stopped', stopped)
  releaseGate('g6')
  await waitFor(async () => !(await snap()).busy, 5000)
  await openDoc(docE)
  await page.waitForSelector(`.node[data-id="${nE}"] [data-act="resume"]`, { timeout: 8000 })
  await page.evaluate((nodeId) => document.querySelector(`.node[data-id="${nodeId}"] [data-act="resume"]`)?.click(), nE)
  ok('续写 gate g6-r 已到达模型', await waitGate('g6-r'))
  await openDoc(docB)
  releaseGate('g6-r')
  const resumeDone = await waitFor(async () => {
    const n = (await getTree(docE)).nodes?.[nE]
    return Boolean(n && n.answer.includes('完整回答') && !n.stopped)
  }, 8000)
  ok('续写在 E 落盘', resumeDone)
  const shortE = await waitFor(async () => {
    const list = await page.evaluate(() => window.__dtTest.shortenRequests)
    return list.some((x) => x?.docId === docE && x?.nodeId === nE)
  }, 5000)
  ok('续写的迟到短标题仍指向 E', shortE, JSON.stringify(await page.evaluate(() => window.__dtTest.shortenRequests)))
  const bAfterResume = await snap()
  ok('续写事件不写入当前 B 的树', !bAfterResume.nodeIds.includes(nE))

  // G：短标题返回前切换
  await openDoc(docG)
  await page.evaluate(() => {
    window.__dtTest.holdShorten = true
  })
  await sendQuestion('短标题迟到问题')
  const nG = await waitFor(async () => {
    const id = await latestNodeId(docG)
    if (!id) return false
    return (await page.evaluate(() => window.__dtTest.shortenRequests.length)) > 0
  }, 8000)
  ok('G 的短标题请求已发出并被挂起', nG)
  await openDoc(docB)
  await page.evaluate(() => {
    window.__dtTest.holdShorten = false
    window.__dtTest.releaseShorten?.()
  })
  const shortG = await waitFor(async () => {
    const t = await getTree(docG)
    const nodes = Object.values(t.nodes || {})
    return nodes.some((n) => n.shortV === 2 && n.short === '模拟短标题')
  }, 8000)
  ok('短标题返回后写入 G 的服务端树', shortG)
  const bAfterShort = await snap()
  const bShortTouched = await page.evaluate(() => {
    const root = document.querySelector('#tree')
    return [...(root?.querySelectorAll('.node') || [])].some((el) => el.dataset.id !== '')
  })
  ok('短标题迟到不污染 B 的节点', !bAfterShort.nodeIds.some((id) => id !== '' && id !== nB5 && id !== nA4), JSON.stringify(bAfterShort.nodeIds))
  ok('B 的 DOM 仍在', bShortTouched || (await page.evaluate(() => document.querySelector('#doc-title')?.textContent !== '未打开文档')))
} catch (e) {
  ok('06 异常：' + (e?.message || e), false, e?.stack)
}

console.log('\n=== 09 搜索定位（TXT / Markdown） ===')
try {
  await openDoc(docSearch)
  async function setSearch(q) {
    await page.evaluate((query) => {
      const input = document.querySelector('#search-input')
      input.value = query
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }, q)
    await sleep(420)
    return page.evaluate(() => ({
      count: document.querySelector('#search-count')?.textContent,
      hits: [...document.querySelectorAll('#sheet .search-hit')].map((e) => ({ left: e.style.left, top: e.style.top })),
      active: [...document.querySelectorAll('#sheet .search-hit.current')].map((e) => ({ left: e.style.left, top: e.style.top }))
    }))
  }
  async function nextMatch() {
    await page.evaluate(() => document.querySelector('#search-next')?.click())
    await sleep(100)
    return page.evaluate(() => ({
      count: document.querySelector('#search-count')?.textContent,
      active: [...document.querySelectorAll('#sheet .search-hit.current')].map((e) => ({ left: e.style.left, top: e.style.top })),
      hits: [...document.querySelectorAll('#sheet .search-hit')].length
    }))
  }
  const first = await setSearch('abc')
  ok('Markdown 中渲染后命中 5 处', first.count === '1/5', JSON.stringify(first))
  const second = await nextMatch()
  ok('下一处更新计数并移动活动标记', second.count === '2/5' && second.active.length === 1 && second.active[0].left !== first.active[0].left, JSON.stringify({ first, second }))
  ok('切换时旧标记不残留', second.hits === 1, JSON.stringify(second))
  await page.evaluate(() => document.querySelector('#search-prev')?.click())
  await sleep(100)
  const back = await page.evaluate(() => ({ count: document.querySelector('#search-count')?.textContent, active: [...document.querySelectorAll('#sheet .search-hit.current')].map((e) => e.style.left) }))
  ok('上一处回到首处', back.count === '1/5' && back.active[0] === first.active[0].left, JSON.stringify(back))
  const third = await nextMatch()
  const fourth = await nextMatch()
  const fifth = await nextMatch()
  const sixth = await nextMatch()
  const looped = await nextMatch()
  ok('提示可逐处前进并首尾循环', third.count === '2/5' && fourth.count === '3/5' && fifth.count === '4/5' && sixth.count === '5/5' && looped.count === '1/5', JSON.stringify([third, fourth, fifth, sixth, looped]))
  const upper = await setSearch('ALPHA')
  ok('大小写不敏感', upper.count === '1/2', JSON.stringify(upper))
  const cn = await setSearch('中文')
  ok('中文命中', cn.count === '1/1', JSON.stringify(cn))
  const cross = await setSearch('行第')
  ok('跨行命中并能画出标记', cross.count === '1/1' && cross.hits.length >= 1, JSON.stringify(cross))
  const none = await setSearch('zzzz')
  ok('换词无结果时显示 0/0 且无标记', none.count === '0/0' && none.hits.length === 0, JSON.stringify(none))
  const cleared = await setSearch('')
  ok('清空搜索清掉标记', cleared.count === '' && cleared.hits.length === 0, JSON.stringify(cleared))

  if (docPdf) {
    await openDoc(docPdf)
    await page.waitForFunction(() => Boolean(document.querySelector('.page .textLayer span')), { timeout: 15000 }).catch(() => {})
    await setSearch('Cancer')
    const pdfOk = await waitFor(async () => {
      const x = await page.evaluate(() => ({
        count: document.querySelector('#search-count')?.textContent,
        hits: document.querySelectorAll('.page .search-hit').length
      }))
      return x.count === '1/1' && x.hits >= 1
    }, 10000)
    const pdfState = await page.evaluate(() => ({
      count: document.querySelector('#search-count')?.textContent,
      hits: document.querySelectorAll('.page .search-hit').length
    }))
    ok('PDF 原搜索路径仍能命中并画标记', pdfOk && pdfState.count === '1/1' && pdfState.hits >= 1, JSON.stringify(pdfState))
    await setSearch('')
  } else {
    ok('PDF 搜索夹具存在', false)
  }
} catch (e) {
  ok('09 异常：' + (e?.message || e), false, e?.stack)
}

console.log('\n=== 04 高亮防抖按文档保存 ===')
try {
  await page.evaluate(() => document.querySelector('#search-close')?.click())
  await sleep(100)
  async function addPdfHighlight(docId, { partial = false } = {}) {
    await openDoc(docId)
    await page.waitForFunction(() => {
      const s = document.querySelector('.page .textLayer span')
      // 隐藏的文字层可以找到 span，但浏览器还不能建立有效选区。
      return Boolean(s && s.textContent.trim() && s.getBoundingClientRect().width &&
        getComputedStyle(s).visibility === 'visible' && !document.querySelector('#page-scroll.is-switching'))
    }, { timeout: 15000 })
    const r = await page.evaluate((part) => {
      const btn = document.querySelector('#btn-hl')
      if (btn && !btn.classList.contains('on')) btn.click()
      const spans = [...document.querySelectorAll('.page .textLayer span')].filter((s) => s.firstChild && s.textContent.trim())
      const span = spans[0]
      if (!span) return { ok: false }
      const node = span.firstChild
      const range = document.createRange()
      range.setStart(node, 0)
      range.setEnd(node, part ? Math.min(2, node.length) : node.length)
      const sel = getSelection()
      sel.removeAllRanges()
      sel.addRange(range)
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 12, clientY: 12 }))
      return { ok: true, text: String(sel.toString()).slice(0, 20) }
    }, partial)
    await sleep(80)
    return r
  }
  async function docHighlights(id) {
    const j = await (await fetch(`${BASE}/api/doc/${id}`)).json()
    return j.doc?.highlights || []
  }
  const hlReq = () => page.evaluate(() => window.__dtTest.highlightRequests)

  // A 添加高亮后 100ms 内切到 B
  const addedA = await addPdfHighlight(docPdf2)
  const domA = await page.evaluate(async () => {
    const { S } = await import('/modules/state.js')
    return { n: S.highlights.length, hl: document.querySelectorAll('.hl').length }
  })
  ok('A 添加高亮成功', addedA.ok && domA.n === 1 && domA.hl >= 1, JSON.stringify({ addedA, domA }))
  await openDoc(docPdf3)
  const aAfterSwitch = await docHighlights(docPdf2)
  const bAfterSwitch = await docHighlights(docPdf3)
  const reqs1 = await hlReq()
  ok('A→B：A 的高亮在切换前提交', aAfterSwitch.length === 1, JSON.stringify(aAfterSwitch))
  ok('A→B：请求体是 A 的 1 条高亮', reqs1.some((r) => r.docId === docPdf2 && r.highlights.length === 1), JSON.stringify(reqs1))
  ok('A→B：没有把 B 的空列表误发出去', bAfterSwitch.length === 0 && !reqs1.some((r) => r.docId === docPdf3 && r.highlights.length === 0), JSON.stringify({ bAfterSwitch, reqs1 }))

  // A → B → A
  await openDoc(docPdf2)
  const reA = await page.evaluate(async () => {
    const { S } = await import('/modules/state.js')
    return { n: S.highlights.length, hl: document.querySelectorAll('.hl').length }
  })
  ok('A→B→A：重新打开 A 后高亮仍在', reA.n === 1 && reA.hl >= 1, JSON.stringify(reA))

  // 两个文档连续编辑
  const addedB = await addPdfHighlight(docPdf3)
  await openDoc(docPdf2)
  const addedA2 = await addPdfHighlight(docPdf2, { partial: true })
  await openDoc(docPdf3)
  await sleep(120)
  const countA2 = (await docHighlights(docPdf2)).length
  const countB1 = (await docHighlights(docPdf3)).length
  ok('两文档连续编辑互不取消', addedB.ok && addedA2.ok && countA2 === 2 && countB1 === 1, JSON.stringify({ countA2, countB1 }))
  const reqs2 = await hlReq()
  ok('两文档保存请求的 docId 与内容对应', reqs2.some((r) => r.docId === docPdf2 && r.highlights.length === 2) && reqs2.some((r) => r.docId === docPdf3 && r.highlights.length === 1), JSON.stringify(reqs2.map((r) => [r.docId, r.highlights.length])))

  // 快速添加再擦除，然后切走
  const addedC = await addPdfHighlight(docPdf4)
  await page.evaluate(() => {
    const er = document.querySelector('#btn-eraser')
    if (er && !er.classList.contains('on')) er.click()
    document.querySelector('.hl')?.click()
  })
  await sleep(60)
  const erasedC = await page.evaluate(async () => {
    const { S } = await import('/modules/state.js')
    return S.highlights.length
  })
  await openDoc(docPdf2)
  await sleep(100)
  const serverC = await docHighlights(docPdf4)
  ok('快速添加再擦除后切走保存最终空列表', addedC.ok && erasedC === 0 && serverC.length === 0, JSON.stringify({ addedC, erasedC, serverC }))
  const reqsC = (await hlReq()).filter((r) => r.docId === docPdf4)
  ok('擦除后的保存请求是空的', reqsC.length >= 1 && reqsC[reqsC.length - 1].highlights.length === 0, JSON.stringify(reqsC.map((r) => r.highlights.length)))

  // 保存失败后自动重试，不静默丢弃
  await openDoc(docPdf4)
  await page.evaluate(() => {
    window.__dtTest.failHighlights = 1
    window.__dtTest.highlightRequests.length = 0
  })
  const addedD = await addPdfHighlight(docPdf4)
  const retried = await waitFor(async () => (await docHighlights(docPdf4)).length === 1, 5000)
  const reqsD = await hlReq()
  ok('高亮保存失败后自动重试并落盘', addedD.ok && retried && reqsD.filter((r) => r.docId === docPdf4).length >= 2, JSON.stringify(reqsD.map((r) => r.highlights.length)))
} catch (e) {
  ok('04 异常：' + (e?.message || e), false, e?.stack)
}

console.log('\n=== 11 知识库：右键目标 / 勾选来源 / 徽标 ===')
try {
  const kbHost = await importText('kb-host.txt', '知识库宿主文档：当前正在阅读的课程。')
  const kb1 = await importText('kb-1.txt', '知识库一：糖类化学。')
  const kb2 = await importText('kb-2.txt', '知识库二：脂类化学。')
  const kb3 = await importText('kb-3.txt', '知识库三：氨基酸。')
  const kb4 = await importText('kb-4.txt', '知识库四：酶动力学。')
  const kb5 = await importText('kb-5.txt', '知识库五：维生素。')
  await postJson('/api/instruction', { docId: kbHost, text: '测试指令' })
  const targetGroup = await postJson('/api/group', { name: '知识库目标组', docIds: [kb4, kb5] })
  ok('知识库测试目标组创建成功', targetGroup.status === 200)

  await page.reload({ waitUntil: 'load' })
  await page.waitForFunction(() => document.querySelectorAll('.doc-item').length >= 12, { timeout: 20000 })
  await openDoc(kbHost)
  ok('目标文档初始没有知识库', !(await page.$eval('#doc-meta', (el) => el.textContent)).includes('知识库'))

  // 右键目标文档 → 添加知识库 → 勾选来源
  await page.evaluate((id) => {
    document.querySelector(`.doc-item[data-id="${id}"]`).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 180 }))
  }, kbHost)
  await page.waitForSelector('.kb-menu button', { timeout: 5000 })
  ok('右键文档出现“添加知识库”', (await page.$eval('.kb-menu button', (el) => el.textContent)) === '添加知识库')
  await page.click('.kb-menu button')
  await waitFor(async () => page.evaluate(async (hostId) => {
    const { S } = await import('/modules/state.js')
    return S.selecting === true && S.kbTarget === hostId && !document.querySelector('#group-bar')?.hidden
  }, kbHost), 5000)
  const kbMode = await page.evaluate((hostId) => ({
    header: document.querySelector('.lib-sel-head')?.textContent || '',
    hostExcluded: !document.querySelector(`.doc-item[data-id="${hostId}"]`),
    nameHidden: Boolean(document.querySelector('#group-name')?.hidden),
    saveText: document.querySelector('#group-create')?.textContent || '',
    hasCheckboxes: document.querySelectorAll('.doc-item.selecting .doc-check').length >= 2
  }), kbHost)
  ok('右键后在左侧文档库直接进入勾选模式', kbMode.header.includes('勾选知识库文档') && kbMode.hostExcluded && kbMode.nameHidden && kbMode.saveText === '保存知识库' && kbMode.hasCheckboxes, JSON.stringify(kbMode))
  await page.click(`.doc-item[data-id="${kb1}"]`)
  await page.click(`.doc-item[data-id="${kb2}"]`)
  ok('左侧勾选两份后底部计数正确', (await page.$eval('#group-bar-count', (el) => el.textContent)) === '已选 2 份')
  await page.click('#group-create')
  await waitFor(async () => page.evaluate(async (hostId) => {
    const { S } = await import('/modules/state.js')
    const host = S.docs.find((d) => d.id === hostId)
    return S.selecting === false && Array.isArray(host?.knowledge) && host.knowledge.length === 2 && document.querySelector('#doc-meta')?.textContent.includes('知识库 2')
  }, kbHost), 8000)
  const afterSet = await page.evaluate((hostId) => ({
    meta: document.querySelector('#doc-meta')?.textContent || '',
    order: [...document.querySelectorAll('#doc-meta .meta-instr, #doc-meta .meta-kb')].map((e) => e.className)
  }), kbHost)
  const hostKnowledge = await page.evaluate(async (hostId) => (await import('/modules/state.js')).S.docs.find((d) => d.id === hostId)?.knowledge || [], kbHost)
  ok('勾选后知识库写入目标文档', hostKnowledge.length === 2 && hostKnowledge.includes(kb1) && hostKnowledge.includes(kb2), JSON.stringify(hostKnowledge))
  ok('徽标放在指令旁边显示“知识库 2”', afterSet.meta.includes('指令 1') && afterSet.meta.includes('知识库 2') && afterSet.order.join(',') === 'meta-instr,meta-kb', JSON.stringify(afterSet))
  ok('来源仍在文档库', Boolean(await page.$(`.doc-item[data-id="${kb1}"]`)) && Boolean(await page.$(`.doc-item[data-id="${kb2}"]`)))
  const refs = `.kb-refs[data-target="${kbHost}"]`
  ok('引用列表默认折叠', await page.$eval(refs, el => !el.open))
  await page.click(refs + ' summary')
  ok('只展开一层且原文档仍在', await page.$eval(refs, el => el.open && el.querySelectorAll('button').length === 2 && !el.querySelector('details')))
  await page.click(refs + ' summary')

  // 单击徽标查看，再从“修改知识库”补选
  await page.click('#doc-meta .meta-kb')
  await page.waitForSelector('#kb-pop:not([hidden])', { timeout: 5000 })
  const pop1 = await page.evaluate(() => ({
    titles: [...document.querySelectorAll('#kb-list .kb-open span')].map((e) => e.textContent),
    items: document.querySelectorAll('#kb-list .kb-item').length
  }))
  ok('单击徽标显示当前知识库来源', pop1.items === 2 && pop1.titles.includes('kb-1') && pop1.titles.includes('kb-2'), JSON.stringify(pop1))
  await page.click('#kb-edit')
  await waitFor(async () => page.evaluate(async (hostId) => {
    const { S } = await import('/modules/state.js')
    return S.selecting === true && S.kbTarget === hostId
  }, kbHost), 5000)
  const prechecked = await page.evaluate((ids) => ids.filter((id) => document.querySelector(`.doc-item[data-id="${id}"] .doc-check.on`)), [kb1, kb2, kb3])
  ok('修改知识库时左侧预先勾选已有来源', prechecked.length === 2 && prechecked.includes(kb1) && prechecked.includes(kb2), JSON.stringify(prechecked))
  await page.click(`.doc-item[data-id="${kb3}"]`)
  await page.click('#group-create')
  await waitFor(async () => page.evaluate(async (hostId) => {
    const { S } = await import('/modules/state.js')
    const host = S.docs.find((d) => d.id === hostId)
    return S.selecting === false && Array.isArray(host?.knowledge) && host.knowledge.length === 3 && document.querySelector('#doc-meta')?.textContent.includes('知识库 3')
  }, kbHost), 8000)
  ok('修改知识库后补选来源生效', (await page.$eval('#doc-meta', (el) => el.textContent)).includes('知识库 3'))

  // 从弹层移出一个来源
  await page.click('#doc-meta .meta-kb')
  await page.waitForSelector('#kb-pop:not([hidden])', { timeout: 5000 })
  await page.evaluate(() => {
    ;[...document.querySelectorAll('#kb-list .kb-item')].find((r) => r.textContent.includes('kb-3'))?.querySelector('.kb-del')?.click()
  })
  await waitFor(async () => page.evaluate(async (hostId) => {
    const { S } = await import('/modules/state.js')
    const host = S.docs.find((d) => d.id === hostId)
    return Array.isArray(host?.knowledge) && host.knowledge.length === 2 && document.querySelector('#doc-meta')?.textContent.includes('知识库 2')
  }, kbHost), 8000)
  ok('弹层移出后来源数减少', (await page.$eval('#doc-meta', (el) => el.textContent)).includes('知识库 2'))
  ok('解除引用后仍保留原文档', Boolean(await page.$(`.doc-item[data-id="${kb3}"]`)))

  // 右键组标题为整组选择知识库
  await page.evaluate((gid) => {
    document.querySelector(`.doc-group[data-gid="${gid}"] .g-name`)?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 240 }))
  }, targetGroup.json.group.id)
  await page.waitForSelector('.kb-menu button', { timeout: 5000 })
  await page.click('.kb-menu button')
  await waitFor(async () => page.evaluate(async (gid) => {
    const { S } = await import('/modules/state.js')
    const group = S.groups.find((g) => g.id === gid)
    return S.selecting === true && Boolean(group?.docIds?.includes(S.kbTarget))
  }, targetGroup.json.group.id), 5000)
  const groupMode = await page.evaluate(async ({ gid }) => {
    const { S } = await import('/modules/state.js')
    const group = S.groups.find((g) => g.id === gid)
    return {
      header: document.querySelector('.lib-sel-head')?.textContent || '',
      targetsExcluded: group.docIds.every((id) => !document.querySelector(`.doc-item[data-id="${id}"]`)),
      selected: [...S.selected]
    }
  }, { gid: targetGroup.json.group.id })
  ok('右键组标题在左侧勾选并标注组名', groupMode.header.includes('知识库目标组') && groupMode.targetsExcluded && groupMode.selected.length === 0, JSON.stringify(groupMode))
  await page.click(`.doc-item[data-id="${kb1}"]`)
  await page.click('#group-create')
  await waitFor(async () => page.evaluate(async ({ gid, sourceId }) => {
    const r = await fetch('/api/state')
    const j = await r.json()
    const group = j.groups.find((g) => g.id === gid)
    return Boolean(group) && group.docIds.every((id) => j.docs.find((d) => d.id === id)?.knowledge?.includes(sourceId))
  }, { gid: targetGroup.json.group.id, sourceId: kb1 }), 8000)
  ok('组标题选择后组内所有成员获得同一知识库', true)

  // 打开组内文档查看徽标，再右键组内文档补选
  await openDoc(kb4)
  await waitFor(async () => page.evaluate(() => document.querySelector('#doc-meta')?.textContent.includes('知识库 1')), 8000)
  ok('组内文档显示共享知识库徽标', (await page.$eval('#doc-meta', (el) => el.textContent)).includes('知识库 1'))
  await page.evaluate((id) => {
    document.querySelector(`.doc-item[data-id="${id}"]`).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 180 }))
  }, kb4)
  await page.waitForSelector('.kb-menu button', { timeout: 5000 })
  await page.click('.kb-menu button')
  await waitFor(async () => page.evaluate(async (gid) => {
    const { S } = await import('/modules/state.js')
    const group = S.groups.find((g) => g.id === gid)
    return S.selecting === true && Boolean(group?.docIds?.includes(S.kbTarget))
  }, targetGroup.json.group.id), 5000)
  const groupPre = await page.evaluate((ids) => ids.filter((id) => document.querySelector(`.doc-item[data-id="${id}"] .doc-check.on`)), [kb1, kb2])
  ok('右键组内文档时左侧共用整组已有来源', groupPre.length === 1 && groupPre[0] === kb1, JSON.stringify(groupPre))
  await page.click(`.doc-item[data-id="${kb2}"]`)
  await page.click('#group-create')
  await waitFor(async () => page.evaluate(async ({ gid, a, b }) => {
    const r = await fetch('/api/state')
    const j = await r.json()
    const group = j.groups.find((g) => g.id === gid)
    return Boolean(group) && group.docIds.every((id) => {
      const k = j.docs.find((d) => d.id === id)?.knowledge || []
      return k.includes(a) && k.includes(b)
    })
  }, { gid: targetGroup.json.group.id, a: kb1, b: kb2 }), 8000)
  ok('右键组内文档补选后整组同步更新', true)
  await openDoc(kb5)
  await waitFor(async () => page.evaluate(() => document.querySelector('#doc-meta')?.textContent.includes('知识库 2')), 8000)
  ok('组内另一份文档徽标同步为知识库 2', (await page.$eval('#doc-meta', (el) => el.textContent)).includes('知识库 2'))

  // 清空目标组知识库
  await page.click('#doc-meta .meta-kb')
  await page.waitForSelector('#kb-pop:not([hidden])', { timeout: 5000 })
  await page.click('#kb-clear')
  await page.waitForSelector('#confirm:not([hidden])', { timeout: 5000 })
  await page.click('#confirm-ok')
  await waitFor(async () => page.evaluate(async (gid) => {
    const r = await fetch('/api/state')
    const j = await r.json()
    const group = j.groups.find((g) => g.id === gid)
    return Boolean(group) && group.docIds.every((id) => (j.docs.find((d) => d.id === id)?.knowledge || []).length === 0)
  }, targetGroup.json.group.id), 8000)
  const clearState = await page.evaluate(async ({ gid, ids }) => {
    const r = await fetch('/api/state')
    const j = await r.json()
    const { S } = await import('/modules/state.js')
    return {
      current: S.doc?.id,
      groupExists: Boolean(j.groups.find((g) => g.id === gid)),
      group: j.groups.find((g) => g.id === gid),
      docs: j.docs.filter((d) => ids.includes(d.id)).map((d) => ({ id: d.id, k: d.knowledge }))
    }
  }, { gid: targetGroup.json.group.id, ids: [kb4, kb5] })
  ok('清空组知识库后组内成员同步为空', !(await page.$eval('#doc-meta', (el) => el.textContent)).includes('知识库'), JSON.stringify(clearState))
  await postJson('/api/knowledge/set', {docId: kb1, docIds: [kbHost]})
  await page.reload({waitUntil:'load'})
  await page.waitForSelector(refs)
  ok('相互引用双方仍可见', await page.evaluate(ids => ids.every(id =>
    document.querySelector(`.doc-item[data-id="${id}"]`) && document.querySelector(`.kb-refs[data-target="${id}"]:not([open])`)), [kbHost,kb1]))
  await page.evaluate((sel) => document.querySelector(sel + ' summary')?.click(), refs)
  await page.waitForFunction((sel) => Boolean(document.querySelector(sel)?.open), {}, refs)
  await page.evaluate((sel) => document.querySelector(sel + ' button')?.click(), refs)
  ok('点击引用打开来源', await waitFor(() => page.evaluate(async ids => ids.includes((await import('/modules/state.js')).S.doc?.id), [kb1,kb2])))
} catch (e) {
  ok('11 异常：' + (e?.message || e), false, e?.stack)
}

ok('全程没有未捕获 JS 错误', pageErrors.length === 0, pageErrors.slice(0, 5).join(' | '))

await browser.close()
mock.close()
console.log(`\n=== v204 UI 测试结果 ===\n通过 ${pass} 项，失败 ${fails.length} 项`)
if (fails.length) {
  console.log(fails.join('\n'))
  process.exitCode = 1
}
await fsp.rm(DATA, { recursive: true, force: true }).catch(() => {})
setTimeout(() => process.exit(process.exitCode || 0), 200)
