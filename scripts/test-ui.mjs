// v153 UI 冒烟测试：独立数据目录 + 假模型 + 本机 Chrome
// 用法：node scripts/test-ui.mjs
import http from 'node:http'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import puppeteer from 'puppeteer-core'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const PORT = Number(process.env.TEST_UI_PORT || 4321)
const MOCK_PORT = Number(process.env.TEST_UI_MOCK_PORT || 4398)
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const DATA = await fsp.mkdtemp(path.join(os.tmpdir(), 'doctree-ui-'))
process.env.DOCTREE_DATA = DATA
process.env.PORT = String(PORT)
process.env.HOST = '127.0.0.1'

const BASE = `http://127.0.0.1:${PORT}`
const CLIENT = { 'x-doctree-client': 'test-suite' }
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/* ---------- 假模型 ---------- */
let lastLlmBody = null
let lastImageBody = null
let lastTitleBody = null
const mock = http.createServer(async (req, res) => {
  let raw = ''
  for await (const c of req) raw += c
  const body = JSON.parse(raw || '{}')
  lastLlmBody = body
  if (raw.includes('image_url')) lastImageBody = body
  if (JSON.stringify(body).includes('标题生成器')) lastTitleBody = body
  const lastUser = [...(body.messages || [])].reverse().find((m) => m.role === 'user')
  const text = '## 模拟结论\n\n这是针对「' + String(lastUser?.content || '').slice(-30) + '」的回答。\n\n- 第一条\n- 第二条'
  if (!body.stream) {
    res.writeHead(200, { 'content-type': 'application/json' })
    return res.end(JSON.stringify({ choices: [{ message: { content: '（模拟摘要）' } }] }))
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  for (const piece of text.match(/[\s\S]{1,8}/g) || []) {
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`)
    await sleep(8)
    if (res.destroyed) return
  }
  res.write(`data: ${JSON.stringify({ choices: [{ delta: {} }], usage: { prompt_tokens: 30, completion_tokens: 20, total_tokens: 50 } })}\n\n`)
  res.write('data: [DONE]\n\n')
  res.end()
})
await new Promise((r) => mock.listen(MOCK_PORT, '127.0.0.1', r))

/* ---------- 服务端 ---------- */
await fsp.writeFile(path.join(DATA, 'config.json'), JSON.stringify({ baseUrl: `http://127.0.0.1:${MOCK_PORT}`, apiKey: 'sk-test', model: 'mock', pageImage: 'never' }))
await import(pathToFileURL(path.join(ROOT, 'server.mjs')).href)
for (let i = 0; i < 60; i++) {
  try {
    if ((await fetch(`${BASE}/api/state`)).ok) break
  } catch {}
  await sleep(100)
}

// 准备两份文档：一份 pdf（验渲染），一份 txt（验提问）
async function upload(filePathDirs, name, bytes) {
  const r = await fetch(`${BASE}/api/import`, {
    method: 'POST',
    headers: { ...CLIENT, 'x-filename': encodeURIComponent(name) },
    body: bytes
  })
  return (await r.json()).doc
}
const pdfPath = path.join(ROOT, 'scripts', 'font-test.pdf')
const pdfDoc = fs.existsSync(pdfPath) ? await upload(null, 'font-test.pdf', await fsp.readFile(pdfPath)) : null
const txtDoc = await upload(null, '冒烟测试.txt', Buffer.from('文档树冒烟测试：本地阅读、划词提问、追问树。\n\n第二段用于搜索命中。'))

/* ---------- 浏览器 ---------- */
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-first-run', '--no-default-browser-check', '--lang=zh-CN'],
  defaultViewport: { width: 1500, height: 950 }
})
const page = await browser.newPage()
const pageErrors = []
page.on('pageerror', (e) => pageErrors.push(e.message))
page.on('console', (m) => {
  if (m.type() === 'error') pageErrors.push(m.text())
})

const ae = () => page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName)
const click = async (sel) => {
  const b = await page.evaluate((s) => {
    const el = document.querySelector(s)
    if (!el) return null
    el.scrollIntoView({ block: 'center' })
    const r = el.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  }, sel)
  if (!b) return false
  await page.mouse.move(b.x, b.y)
  await sleep(60)
  await page.mouse.click(b.x, b.y)
  await sleep(260)
  return true
}

await page.goto(`${BASE}/`, { waitUntil: 'load' })
await page.evaluate(() => {
  localStorage.setItem('dt:seenWelcome', '1')
  localStorage.setItem('dt:verCheckOff', '1')
})
await page.reload({ waitUntil: 'load' })
await sleep(2000)

console.log('\n=== 1. 加载 / 版本 ===')
{
  const pkg = JSON.parse(await fsp.readFile(path.join(ROOT, 'package.json'), 'utf8'))
  const js = (await (await fetch(`${BASE}/app.js`)).text()) + (await (await fetch(`${BASE}/modules/state.js`)).text())
  ok('UI_VERSION 与 APP_VERSION 一致', js.includes(`const APP_VERSION = '${pkg.version}'`), pkg.version)
  const st = await (await fetch(`${BASE}/api/state`)).json()
  ok('服务端版本一致', st.serverVersion === pkg.version, st.serverVersion)
ok('页面没有 JS 报错', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '))
  const theme = await page.evaluate(() => ({
    bg: getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
    mode: document.documentElement.dataset.mode,
    colorScheme: document.documentElement.style.colorScheme
  }))
  const bgL = Number((theme.bg.match(/([\d.]+)%\)/) || [])[1] || 0)
  ok('固定浅色主题（不再有深色模式）', theme.mode === 'light' && theme.colorScheme === 'light', JSON.stringify(theme))
  ok('浅色背景够亮（L ≥ 90%）', bgL >= 90, theme.bg)
  ok('模块化：app.js 引用了 modules/', js.includes('./modules/util.js') && js.includes('./modules/api.js'))
  // v170 焦点规则：只有鼠标点输入框区域才聚焦，启动时不再自动抢焦点
  ok('启动后焦点不在输入框（等用户点）', (await ae()) !== 'q', await ae())
  ok('不再有自动焦点管理器', await page.evaluate(() => !window.DTFocus))
  const qbox = await page.evaluate(() => {
    const r = document.querySelector('#q').getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  await page.mouse.click(qbox.x, qbox.y)
  await sleep(200)
  ok('点输入框才聚焦', (await ae()) === 'q', await ae())
}

console.log('\n=== 2. 文档渲染 ===')
if (pdfDoc) {
  await page.evaluate((id) => window.openDocForTest?.(id), pdfDoc.id)
  // openDoc 不在 window 上，改为点文档列表
  await page.evaluate((id) => {
    const row = document.querySelector(`#doc-list .doc-item[data-id="${id}"]`)
    row?.click()
  }, pdfDoc.id)
  await sleep(2500)
  const pages = await page.evaluate(() => document.querySelectorAll('.page').length)
  ok('PDF 页框已渲染', pages > 0, 'pages=' + pages)
  const drawn = await page.evaluate(() => document.querySelectorAll('.page[data-drawn="1"]').length)
  ok('至少一页画布已绘制', drawn > 0, 'drawn=' + drawn)

  // 方向键翻页（v170）：焦点只在点输入框时才进来，点页面之后方向键归 viewer
  {
    // 先点页面（焦点离开输入框）
    const pageBox = await page.evaluate(() => {
      const r = document.querySelector('.page').getBoundingClientRect()
      return { x: r.left + 30, y: r.top + 30 }
    })
    await page.mouse.click(pageBox.x, pageBox.y)
    await sleep(250)
    const left = await ae()
    ok('点页面后焦点离开输入框', left !== 'q', left)

    const scrollable = await page.evaluate(() => {
      const sc = document.querySelector('#page-scroll')
      return sc.scrollHeight > sc.clientHeight + 4
    })
    if (scrollable) {
      const before = await page.evaluate(() => document.querySelector('#page-scroll').scrollTop)
      await page.keyboard.press('ArrowDown')
      await sleep(350)
      const after = await page.evaluate(() => document.querySelector('#page-scroll').scrollTop)
      ok('焦点不在输入框时：ArrowDown 滚动页面', after > before, `${before} → ${after}`)
    } else {
      const routed = await page.evaluate(() => {
        const ev = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
        document.body.dispatchEvent(ev)
        return ev.defaultPrevented
      })
      ok('焦点不在输入框时：方向键交给 viewer', routed === true, 'single-page pdf')
    }

    const total = await page.evaluate(() => document.querySelectorAll('.page').length)
    if (total > 1) {
      const p1 = await page.evaluate(() => Number(document.querySelector('#page-input')?.value || 1))
      await page.keyboard.press('ArrowRight')
      await sleep(350)
      const p2 = await page.evaluate(() => Number(document.querySelector('#page-input')?.value || 1))
      ok('焦点不在输入框时：ArrowRight 翻到下一页', p2 > p1, `${p1} → ${p2.page}`)
    } else {
      console.log('  (skip: 单页 PDF，跳过 ArrowRight 翻页断言)')
    }

    // 点输入框：这是唯一的聚焦入口；此后方向键归输入框（浏览器默认行为，不该被 preventDefault）
    const qb = await page.evaluate(() => {
      const r = document.querySelector('#q').getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })
    await page.mouse.click(qb.x, qb.y)
    await sleep(200)
    ok('点输入框后焦点在输入框', (await ae()) === 'q', await ae())
    const inBox = await page.evaluate(() => {
      const q = document.querySelector('#q')
      q.value = '有字时方向键不翻页'
      q.setSelectionRange(q.value.length, q.value.length)
      const ev = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
      q.dispatchEvent(ev)
      return { prevented: ev.defaultPrevented, value: q.value }
    })
    ok('输入框内方向键不被 viewer 拦截', inBox.prevented === false, JSON.stringify(inBox))
    ok('输入内容不受影响', inBox.value.includes('有字时方向键不翻页'), inBox.value)
    await page.evaluate(() => {
      document.querySelector('#q').value = ''
      document.querySelector('#page-scroll').scrollTop = 0
    })
    await sleep(150)
  }
  // 拖选 PDF 文字后直接打字（v163 回归）：不能丢焦点、第一个字符也不能丢
  await page.evaluate(() => {
    document.querySelector('#q').value = ''
    window.getSelection()?.removeAllRanges()
  })
  const span = await page.evaluate(() => {
    const s = [...document.querySelectorAll('.textLayer span')].filter((x) => (x.textContent || '').trim().length > 3)
    if (!s.length) return null
    const el = s[Math.min(2, s.length - 1)]
    el.scrollIntoView({ block: 'center' })
    const r = el.getBoundingClientRect()
    return { x1: r.left + 2, y1: r.top + r.height / 2, x2: r.right - 2, y2: r.top + r.height / 2 }
  })
  if (span) {
    await page.mouse.move(span.x1, span.y1)
    await page.mouse.down()
    await page.mouse.move(span.x2, span.y2, { steps: 6 })
    await page.mouse.up()
    await sleep(350)
    const held = await page.evaluate(() => ({
      sel: String(window.getSelection() || '').trim().length,
      chip: !document.querySelector('#anchor-chip')?.hidden,
      floatVisible: !document.querySelector('#float-menu')?.hidden,
      floatText: document.querySelector('#float-menu')?.textContent || ''
    }))
    ok('拖选后选区保留（不抢焦点）', held.sel > 0, JSON.stringify(held))
    ok('拖选只弹浮层，不立刻挂锚点', held.chip === false && held.floatVisible === true, JSON.stringify(held))
    ok('浮层是「用这段提问」', held.floatText.includes('用这段提问'), held.floatText)

    // v170：选中文字不会把焦点搬进输入框
    const afterSelect = await ae()
    ok('拖选后焦点没有被搬进输入框', afterSelect !== 'q', afterSelect)

    // 点浮层之后才真正挂上引用（但也不搬焦点）
    const fb = await page.evaluate(() => {
      const b = document.querySelector('#float-menu button')
      if (!b) return null
      const r = b.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })
    if (fb) {
      await page.mouse.click(fb.x, fb.y)
      await sleep(350)
    }
    const armed = await page.evaluate(() => ({
      chip: !document.querySelector('#anchor-chip')?.hidden,
      text: document.querySelector('#anchor-chip .chip-text')?.textContent || '',
      ae: document.activeElement?.id || document.activeElement?.tagName
    }))
    ok('点「用这段提问」后才挂上引用', armed.chip === true, JSON.stringify(armed))
    ok('引用 chip 带上了选中的文字', armed.text.includes('第 1 页'), armed.text)
    ok('点浮层不抢焦点', armed.ae !== 'q', armed.ae)

    // 想输入就点输入框 —— 这是唯一的聚焦入口
    const qb2 = await page.evaluate(() => {
      const r = document.querySelector('#q').getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })
    await page.mouse.click(qb2.x, qb2.y)
    await sleep(200)
    await page.keyboard.type('ab')
    await sleep(400)
    const typed = await page.evaluate(() => ({ ae: document.activeElement?.id || document.activeElement?.tagName, value: document.querySelector('#q').value }))
    ok('点输入框后可以输入', typed.ae === 'q' && typed.value.includes('ab'), JSON.stringify(typed))
    // 清掉 chip，别影响后面的提问用例
    await page.evaluate(() => {
      document.querySelector('#anchor-chip .chip-x')?.click()
      document.querySelector('#q').value = ''
    })
    await sleep(200)
  } else {
    console.log('  (skip: 这个 PDF 没有文本层)')
  }
} else {
  console.log('  (skip: 没有 font-test.pdf)')
}
{
  await page.evaluate((id) => {
    const row = document.querySelector(`#doc-list .doc-item[data-id="${id}"]`)
    row?.click()
  }, txtDoc.id)
  await sleep(1200)
  const hasSheet = await page.evaluate(() => Boolean(document.querySelector('#sheet')))
  ok('txt 文档渲染成 sheet', hasSheet)
  // 先把焦点从输入框移开，再切一次文档（PDF → 回 txt）：不应该被自动搬回输入框
  await page.evaluate(() => document.activeElement?.blur?.())
  await sleep(150)
  if (pdfDoc) {
    await page.evaluate((id) => {
      document.querySelector(`#doc-list .doc-item[data-id="${id}"]`)?.click()
    }, pdfDoc.id)
    await sleep(900)
  }
  await page.evaluate((id) => {
    document.querySelector(`#doc-list .doc-item[data-id="${id}"]`)?.click()
  }, txtDoc.id)
  await sleep(900)
  ok('切换文档不会自动抢焦点', (await ae()) !== 'q', await ae())
}

console.log('\n=== 3. 提问（真 UI + 假模型） ===')
{
  await page.click('#q')
  await page.keyboard.type('这段在讲什么？')
  await page.keyboard.press('Enter')
  await sleep(300)
  ok('发送后焦点仍在输入框', (await ae()) === 'q', await ae())
  await sleep(2500)
  const node = await page.evaluate(() => {
    const el = document.querySelector('#tree .node')
    return el ? { q: el.querySelector('.node-q')?.textContent, a: el.querySelector('.answer')?.textContent || '', count: document.querySelectorAll('#tree .node').length } : null
  })
  ok('树里出现节点', Boolean(node), JSON.stringify(node))
  ok('节点显示问题', (node?.q || '').includes('这段在讲什么'), node?.q)
  ok('回答有内容', (node?.a || '').length > 5, node?.a)
  ok('节点计数更新', (node?.count || 0) === 1, 'count=' + node?.count)
  ok('发送后输入框已清空', (await page.evaluate(() => document.querySelector('#q').value)) === '')

  // 粘贴图片：应该挂到本次提问（跟着问题发出去），而不是导入成文档
  const docsBefore = await page.evaluate(() => document.querySelectorAll('#doc-list .doc-item').length)
  const pasted = await page.evaluate(async () => {
    const cv = document.createElement('canvas')
    cv.width = 60
    cv.height = 30
    const ctx = cv.getContext('2d')
    ctx.fillStyle = '#c33'
    ctx.fillRect(0, 0, 60, 30)
    const blob = await new Promise((r) => cv.toBlob(r, 'image/png'))
    const file = new File([blob], 'clip.png', { type: 'image/png' })
    const dt = new DataTransfer()
    dt.items.add(file)
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 900))
    const chip = document.querySelector('#shot-chip')
    return {
      hidden: chip.hidden,
      isDataUrl: String(chip.querySelector('img')?.src || '').startsWith('data:image/'),
      note: chip.querySelector('.shot-note')?.textContent || '',
      focus: document.activeElement?.id
    }
  })
  const docsAfter = await page.evaluate(() => document.querySelectorAll('#doc-list .doc-item').length)
  ok('粘贴图片不会导入成文档', docsBefore === docsAfter, `${docsBefore} → ${docsAfter}`)
  ok('粘贴的图片挂在输入框上', pasted.hidden === false && pasted.isDataUrl, JSON.stringify(pasted))
  ok('图片 chip 注明会随本次提问发送', pasted.note.includes('随本次提问'), pasted.note)
  ok('粘贴图片不会搬走焦点', pasted.focus === 'q', pasted.focus)

  // 带上这张图发一条，服务端应把它作为 image_url 送给模型
  await page.click('#q')
  await page.keyboard.type('这张图是什么？')
  await page.keyboard.press('Enter')
  await sleep(2600)
  const sent = await page.evaluate(() => {
    const el = [...document.querySelectorAll('#tree .node')].pop()
    return el ? { q: el.querySelector('.node-q')?.textContent || '', chipHidden: document.querySelector('#shot-chip').hidden } : null
  })
  ok('带图提问发出去了', (sent?.q || '').includes('这张图'), JSON.stringify(sent))
  ok('发出后图片 chip 清空', sent?.chipHidden === true)
  // 选图按钮：点「图片」→ 文件选择框 → 挂到本次提问（同样不导入成文档）
  const imgPath = path.join(DATA, 'pick-me.png')
  await fsp.writeFile(
    imgPath,
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    )
  )
  const docsBeforePick = await page.evaluate(() => document.querySelectorAll('#doc-list .doc-item').length)
  const [chooser] = await Promise.all([page.waitForFileChooser(), page.click('#btn-image')])
  await chooser.accept([imgPath])
  await sleep(900)
  const picked = await page.evaluate(() => {
    const chip = document.querySelector('#shot-chip')
    return {
      hidden: chip.hidden,
      isDataUrl: String(chip.querySelector('img')?.src || '').startsWith('data:image/'),
      docs: document.querySelectorAll('#doc-list .doc-item').length,
      focus: document.activeElement?.id,
      inputCleared: !document.querySelector('#image-input').value
    }
  })
  ok('「图片」按钮选图：挂到输入框而不是导入', picked.hidden === false && picked.isDataUrl, JSON.stringify(picked))
  ok('选图后文档数不变', picked.docs === docsBeforePick, `${docsBeforePick} → ${picked.docs}`)
  ok('选图按钮不会自动抢焦点', picked.focus !== 'q', picked.focus)
  ok('选图后 file input 已重置（可连续选同一张）', picked.inputCleared === true)
  // 清掉这张图，避免影响后面的图片发送用例
  await page.evaluate(() => {
    document.querySelector('#shot-chip .chip-x').click()
  })
  await sleep(300)
  const parts = (lastImageBody?.messages || []).flatMap((m) => (Array.isArray(m.content) ? m.content : []))
  ok('服务端把图片作为 image_url 送给模型', parts.some((p) => p.type === 'image_url' && String(p.image_url?.url || '').startsWith('data:image/')))
  // 清理：删掉刚才这条带图提问，后面的删除/孤儿节点用例依赖“树里只剩 1 条”
  await page.evaluate(async (docId) => {
    const d = await (await fetch('/api/doc/' + docId)).json()
    const n = Object.values(d.tree.nodes || {}).find((x) => String(x.question || '').includes('这张图'))
    if (!n) return
    await fetch('/api/node/delete', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-doctree-client': 'test' },
      body: JSON.stringify({ docId, nodeId: n.id })
    })
  }, txtDoc.id)
  await page.reload({ waitUntil: 'load' })
  await sleep(2200)
}

console.log('\n=== 3.5 复现 v147~v151 报过的问题 ===')
{
  // Bug 4.3 / 5：在回答里拖选文字，松手只应出现浮层，不应自动挂追问
  const drag = await page.evaluate(() => {
    const ans = document.querySelector('#tree .node .answer')
    const r = document.createRange()
    r.selectNodeContents(ans)
    const rect = [...r.getClientRects()].find((x) => x.width > 40) || ans.getBoundingClientRect()
    return { x1: rect.left + 4, y1: rect.top + rect.height / 2, x2: rect.left + Math.min(rect.width - 4, 140), y2: rect.top + rect.height / 2 }
  })
  await page.mouse.move(drag.x1, drag.y1)
  await page.mouse.down()
  await page.mouse.move(drag.x2, drag.y2, { steps: 6 })
  await page.mouse.up()
  await sleep(400)
  const afterSel = await page.evaluate(() => ({
    chipHidden: document.querySelector('#anchor-chip').hidden,
    floatVisible: !document.querySelector('#float-menu').hidden,
    armed: Boolean(document.querySelector('#tree .node.armed')),
    selected: !window.getSelection().isCollapsed
  }))
  ok('Bug4.3/5：拖选回答只出浮层，不自动挂追问', afterSel.chipHidden && afterSel.floatVisible && !afterSel.armed, JSON.stringify(afterSel))
  ok('拖选后选区仍然保留', afterSel.selected)
  const fb = await page.evaluate(() => {
    const b = document.querySelector('#float-menu button')
    if (!b) return null
    const r = b.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  if (fb) {
    await page.mouse.click(fb.x, fb.y)
    await sleep(300)
  }
  const afterFloat = await page.evaluate(() => ({
    chipHidden: document.querySelector('#anchor-chip').hidden,
    armed: Boolean(document.querySelector('#tree .node.armed')),
    ae: document.activeElement?.id || document.activeElement?.tagName
  }))
  ok('点「追问这段」之后才挂上（不搬焦点）', afterFloat.chipHidden === false && afterFloat.armed === true && afterFloat.ae !== 'q', JSON.stringify(afterFloat))

  // Bug 2：选中回答 → Ctrl+C → 点几次空白 → 点「追问」→ 不应丢光标
  await page.evaluate(() => {
    const ans = document.querySelector('#tree .node .answer')
    const r = document.createRange()
    r.selectNodeContents(ans)
    const s = window.getSelection()
    s.removeAllRanges()
    s.addRange(r)
  })
  await page.keyboard.down('Control')
  await page.keyboard.press('c')
  await page.keyboard.up('Control')
  const treeBox = await page.evaluate(() => {
    const r = document.querySelector('#tree').getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height - 24 }
  })
  await page.mouse.click(treeBox.x, treeBox.y)
  await sleep(150)
  await page.mouse.click(treeBox.x, treeBox.y)
  await sleep(150)
  const againBtn = await page.evaluate(() => {
    const b = document.querySelector('#tree .node .node-actions [data-act="again"]')
    if (!b) return null
    const r = b.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  ok('找到「追问」按钮', Boolean(againBtn))
  if (againBtn) {
    await page.mouse.move(againBtn.x, againBtn.y)
    await sleep(80)
    await page.mouse.click(againBtn.x, againBtn.y)
    await sleep(350)
    ok('Bug2：点「追问」后只挂引用，不抢焦点', (await ae()) !== 'q', await ae())
    const chip = await page.evaluate(() => {
      const c = document.querySelector('#anchor-chip')
      return { hidden: c.hidden, text: c.querySelector('.chip-text')?.textContent || '' }
    })
    ok('Bug3：chip 显示的是这条的问题（不是“整段提问”）', chip.text.includes('这段在讲什么'), chip.text)
    ok('Bug3：当前追问节点有 armed 高亮', await page.evaluate(() => Boolean(document.querySelector('#tree .node.armed'))))
    ok('Bug3：选中任务结束后没有残留选区', await page.evaluate(() => window.getSelection().isCollapsed))
  }

  // Bug 4.1：只有 label/conditions 的空化学块，应该保留原代码块，不渲染空结构
  const chem = await page.evaluate(async () => {
    const mod = await import('/chem.js?v=1.0.43')
    const host = document.createElement('div')
    host.innerHTML = '<pre><code class="language-smiles">label: p-hydroxyazobenzene\nconditions: pH 7-10</code></pre>'
    document.body.appendChild(host)
    mod.enhanceChemBlocks(host)
    await new Promise((r) => setTimeout(r, 600))
    const out = {
      figures: host.querySelectorAll('.chem-figure').length,
      keepsPre: Boolean(host.querySelector('pre code')),
      text: host.textContent.trim().slice(0, 40)
    }
    host.remove()
    return out
  })
  ok('Bug4.1：空化学块不生成化学卡片', chem.figures === 0, JSON.stringify(chem))
  ok('Bug4.1：空化学块保留原代码块', chem.keepsPre)

  // Bug 3：删除节点后，指向它的待追问状态必须被清空
  // 注意：删除确认必须是**应用内弹窗**，不能用原生 confirm（会打断输入法）
  let nativeDialogs = 0
  page.on('dialog', (d) => {
    nativeDialogs++
    d.accept()
  })
  const delBtn = await page.evaluate(() => {
    const b = document.querySelector('#tree .node .node-actions [data-act="del"]')
    if (!b) return null
    const r = b.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  if (delBtn) {
    await page.mouse.move(delBtn.x, delBtn.y)
    await sleep(80)
    await page.mouse.click(delBtn.x, delBtn.y)
    await sleep(400)
    const modal = await page.evaluate(() => {
      const m = document.querySelector('#confirm')
      return { open: Boolean(m && !m.hidden), text: m?.querySelector('#confirm-text')?.textContent || '' }
    })
    ok('删除确认是应用内弹窗', modal.open === true, JSON.stringify(modal))
    ok('没有弹出原生 confirm', nativeDialogs === 0, 'dialogs=' + nativeDialogs)
    const okBtn = await page.evaluate(() => {
      const b = document.querySelector('#confirm-ok')
      const r = b.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })
    await page.mouse.click(okBtn.x, okBtn.y)
    await sleep(900)
    const after = await page.evaluate(() => ({
      nodes: document.querySelectorAll('#tree .node').length,
      chipHidden: document.querySelector('#anchor-chip').hidden,
      modalOpen: !document.querySelector('#confirm').hidden,
      ae: document.activeElement?.id || document.activeElement?.tagName
    }))
    ok('删除后树里没有节点', after.nodes === 0, 'nodes=' + after.nodes)
    ok('删除后待追问 chip 被清空', after.chipHidden === true)
    ok('确认框关闭', after.modalOpen === false)
    ok('确认删除后不会自动抢焦点', after.ae !== 'q', after.ae)
  } else {
    ok('找到「删除」按钮', false)
  }

  // 防御：父节点已不存在的“孤儿”节点也要能渲染出来（历史数据/陈旧 pending 的兜底）
  await page.evaluate(async (docId) => {
    await window.fetch('/api/ask', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-doctree-client': 'test' },
      body: JSON.stringify({ docId, question: '孤儿节点测试', parentId: 'deadbeef0000', anchor: { kind: 'doc', page: 1, quote: '' } })
    })
  }, txtDoc.id)
  await sleep(1500)
  await page.reload({ waitUntil: 'load' })
  await sleep(2000)
  const orphan = await page.evaluate(() => ({
    nodes: document.querySelectorAll('#tree .node').length,
    q: document.querySelector('#tree .node .node-q')?.textContent || ''
  }))
  ok('孤儿节点仍能渲染（父节点不存在时挂到根）', orphan.nodes === 1, JSON.stringify(orphan))
  ok('孤儿节点问题可见', orphan.q.includes('孤儿节点测试'), orphan.q)
}

console.log('\n=== 4. Markdown / 外链 / 代码块 ===')
{
  const res = await page.evaluate(async () => {
    const mod = await import('/modules/markdown.js')
    const html = mod.renderMarkdown('[来源](https://example.com/x) 和 `code` 和 $x^2$')
    const d = document.createElement('div')
    d.innerHTML = html
    const a = d.querySelector('a')
    return { html, target: a?.getAttribute('target'), rel: a?.getAttribute('rel'), katex: Boolean(d.querySelector('.katex')) }
  })
  ok('外链加了 target=_blank', res.target === '_blank', JSON.stringify(res.target))
  ok('外链加了 rel=noopener', (res.rel || '').includes('noopener'), res.rel)
  ok('KaTeX 仍然渲染', res.katex, res.html.slice(0, 120))
}

console.log('\n=== 4.4b 行内标题会被规范化 ===')
{
  const md = await page.evaluate(async () => {
    const m = await import('/modules/markdown.js')
    return {
      inline: m.renderMarkdown('我先检查文档组，再汇总框架。## 先说明范围\n\n正文'),
      proper: m.renderMarkdown('## 标题\n\n正文'),
      code: m.renderMarkdown('```js\nconst a = "## 注释"\n```'),
      csharp: m.renderMarkdown('这里用 C# 语言写。'),
      teal: m.renderMarkdown('参数是 `a## b` 的写法')
    }
  })
  ok('句尾的 ## 会被拆成独立标题', /<h2[^>]*>先说明范围<\/h2>/.test(md.inline) && !md.inline.includes('## 先说明范围'), md.inline.slice(0, 120))
  ok('正常标题仍然渲染', /<h2[^>]*>标题<\/h2>/.test(md.proper), md.proper.slice(0, 80))
  ok('代码块里的 ## 不动', md.code.includes('## 注释'), md.code.slice(0, 120))
  ok('C# 这种单个 # 不误伤', md.csharp.includes('C#') && !md.csharp.includes('<h1'), md.csharp.slice(0, 80))
  ok('行内代码里的 ## 不动', md.teal.includes('a## b'), md.teal.slice(0, 120))
}

console.log('\n=== 4.4c 单个 ~ 不再是删除线 ===')
{
  const md = await page.evaluate(async () => {
    const m = await import('/modules/markdown.js')
    return {
      range: m.renderMarkdown('pH 8~9 的作用，最佳 pH 7~10，若 pH>10 不行'),
      del: m.renderMarkdown('这是 ~~删除线~~ 测试'),
      code: m.renderMarkdown('代码 `a ~ b` 里的 ~ 不动')
    }
  })
  ok('pH 8~9 不被当删除线', md.range.includes('8~9') && md.range.includes('7~10') && !md.range.includes('<del>'), md.range.slice(0, 160))
  ok('真正的 ~~删除线~~ 仍然生效', md.del.includes('<del>删除线</del>'), md.del.slice(0, 120))
  ok('行内代码里的 ~ 不动', md.code.includes('a ~ b'), md.code.slice(0, 120))
}

console.log('\n=== 4.5 化学：真 RDKit 渲染 / 不再裁剪 / 部分失败不算超时 ===')
{
  const reaction =
    'label: diazotization of aniline\nreaction: Nc1ccccc1.O=N[O-]>>N#[N+]c1ccccc1\nreagents: HNO2, HCl\nconditions: 0-5 °C, aqueous'
  await page.evaluate(async (src) => {
    const mod = await import('/chem.js')
    const host = document.createElement('div')
    host.id = 'chem-real'
    host.innerHTML = '<pre><code class="language-reaction"></code></pre>'
    host.querySelector('code').textContent = src
    document.body.appendChild(host)
    mod.enhanceChemBlocks(host)
  }, reaction)

  let fig = null
  for (let i = 0; i < 40; i++) {
    await sleep(250)
    fig = await page.evaluate(() => {
      const f = document.querySelector('#chem-real .chem-figure')
      if (!f || f.dataset.state === 'rendering') return null
      return { state: f.dataset.state, text: f.textContent.replace(/\s+/g, ' ').slice(0, 120) }
    })
    if (fig) break
  }
  ok('反应式渲染完成', Boolean(fig), JSON.stringify(fig))
  const chem = await page.evaluate(() => {
    const f = document.querySelector('#chem-real .chem-figure')
    if (!f) return null
    const canvas = f.querySelector('.chem-canvas')
    const cr = canvas.getBoundingClientRect()
    const ag = f.querySelector('.chem-agents')?.getBoundingClientRect()
    const cd = f.querySelector('.chem-cond-arrow')?.getBoundingClientRect()
    return {
      state: f.dataset.state,
      parts: f.querySelectorAll('.chem-part svg').length,
      errors: f.querySelectorAll('.chem-part-error').length,
      agents: f.querySelector('.chem-agents')?.textContent || '',
      cond: f.querySelector('.chem-cond-arrow')?.textContent || '',
      // 上下不裁剪：标签必须完整落在画布内（留 2px 容差）
      agentsInside: !ag || (ag.top >= cr.top - 2 && ag.bottom <= cr.bottom + 2),
      condInside: !cd || (cd.top >= cr.top - 2 && cd.bottom <= cr.bottom + 2)
    }
  })
  ok('三个组分都画出了结构（不是“SMILES 无法解析”）', chem && chem.parts === 3 && chem.errors === 0, JSON.stringify(chem))
  ok('试剂显示在箭头上方', (chem?.agents || '').includes('HNO2'), chem?.agents)
  ok('条件完整显示（0-5 °C, aqueous）', (chem?.cond || '').includes('aqueous'), chem?.cond)
  ok('条件/试剂没有被裁掉', chem?.agentsInside === true && chem?.condInside === true, JSON.stringify(chem))

  // 部分组分非法：应停在 partial，15 秒后不能被改成“渲染超时”
  await page.evaluate(async () => {
    const mod = await import('/chem.js')
    const host = document.createElement('div')
    host.id = 'chem-partial'
    host.innerHTML = '<pre><code class="language-reaction">label: partial test\nreaction: CCO.NOT_A_SMILES>>CC</code></pre>'
    document.body.appendChild(host)
    mod.enhanceChemBlocks(host)
  })
  await sleep(1000)
  const partial1 = await page.evaluate(() => document.querySelector('#chem-partial .chem-figure')?.dataset.state)
  await sleep(15500)
  const partial2 = await page.evaluate(() => {
    const f = document.querySelector('#chem-partial .chem-figure')
    return f ? { state: f.dataset.state, text: f.textContent.replace(/\s+/g, ' ').slice(0, 80) } : null
  })
  ok('部分失败时状态是 partial', partial1 === 'partial', String(partial1))
  ok('partial 不会被 15 秒看门狗覆盖成“渲染超时”', partial2 && partial2.state === 'partial' && !partial2.text.includes('渲染超时'), JSON.stringify(partial2))

  // 中线对齐：+ 号、箭头线、两侧结构三者中心必须在同一条水平中线上
  await page.evaluate(async () => {
    const mod = await import('/chem.js')
    const host = document.createElement('div')
    host.id = 'chem-align'
    host.innerHTML =
      '<pre><code class="language-reaction">label: align test\nreaction: Nc1ccccc1.O=N[O-]>>N#[N+]c1ccccc1\nreagents: HNO2, HCl\nconditions: 0-5 °C, aqueous</code></pre>'
    document.body.appendChild(host)
    mod.enhanceChemBlocks(host)
  }, reaction)
  let align = null
  for (let i = 0; i < 40; i++) {
    await sleep(250)
    align = await page.evaluate(() => {
      const f = document.querySelector('#chem-align .chem-figure')
      if (!f || f.dataset.state === 'rendering') return null
      const mid = (el) => {
        const r = el.getBoundingClientRect()
        return r.top + r.height / 2
      }
      const plus = f.querySelector('.chem-plus')
      const line = f.querySelector('.chem-arrow-line')
      const parts = [...f.querySelectorAll('.chem-part')]
      if (!plus || !line || !parts.length) return { missing: true }
      return {
        plus: mid(plus),
        line: mid(line),
        parts: parts.map(mid)
      }
    })
    if (align && !align.missing) break
  }
  ok('找到 + 号与箭头线', Boolean(align && !align.missing), JSON.stringify(align))
  if (align && !align.missing) {
    const dPlusLine = Math.abs(align.plus - align.line)
    const dParts = Math.max(...align.parts.map((p) => Math.abs(p - align.line)))
    ok('+ 号和箭头线在同一条中线上（≤2px）', dPlusLine <= 2, 'Δ=' + dPlusLine.toFixed(2))
    ok('两侧结构中心也在同一条中线上（≤2px）', dParts <= 2, 'Δ=' + dParts.toFixed(2))
  }

  // 没有 reagents、只有 conditions（用户报的“箭头飞了”场景）：箭头线仍须在正中，条件紧贴箭头
  await page.evaluate(async () => {
    const mod = await import('/chem.js')
    const host = document.createElement('div')
    host.id = 'chem-noreagent'
    host.innerHTML =
      '<pre><code class="language-reaction">label: coupling\nreaction: N#[N+]c1ccccc1.CN(C)c1ccccc1>>CN(C)c1ccc(/N=N/c2ccccc2)cc1\nconditions: pH 5-7</code></pre>'
    document.body.appendChild(host)
    mod.enhanceChemBlocks(host)
  })
  let nr = null
  for (let i = 0; i < 40; i++) {
    await sleep(250)
    nr = await page.evaluate(() => {
      const f = document.querySelector('#chem-noreagent .chem-figure')
      if (!f || f.dataset.state === 'rendering') return null
      const line = f.querySelector('.chem-arrow-line')
      const cond = f.querySelector('.chem-cond-arrow')
      if (!line) return { missing: true }
      const lr = line.getBoundingClientRect()
      const fr = f.querySelector('.chem-canvas').getBoundingClientRect()
      const cr = cond?.getBoundingClientRect()
      return {
        lineCenter: lr.top + lr.height / 2,
        canvasCenter: fr.top + fr.height / 2,
        condGap: cr ? cr.top - lr.bottom : null,
        parts: [...f.querySelectorAll('.chem-part')].map((el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2 }),
        agents: Boolean(f.querySelector('.chem-agents'))
      }
    })
    if (nr && !nr.missing) break
  }
  ok('没有试剂时也能找到箭头线', Boolean(nr && !nr.missing), JSON.stringify(nr))
  if (nr && !nr.missing) {
    const dLineParts = Math.max(...nr.parts.map((p) => Math.abs(p - nr.lineCenter)))
    ok('没有试剂时箭头线与结构中心同线（≤2px）', dLineParts <= 2, 'Δ=' + dLineParts.toFixed(2))
    ok('条件紧贴箭头下方（0–10px）', nr.condGap != null && nr.condGap >= 0 && nr.condGap <= 10, 'gap=' + nr.condGap)
    ok('没有试剂时不渲染空 agents', nr.agents === false)
  }

  // 左右同一个分子（模型把「分子式」写成 reaction）：不该画箭头，只画一个结构
  const same = await page.evaluate(async () => {
    const mod = await import('/chem.js')
    const mo = 'CN(C)c1ccc(/N=N/c2ccc(S(=O)(=O)[O-])cc2)cc1'
    const host = document.createElement('div')
    host.id = 'chem-same'
    host.innerHTML = '<pre><code class="language-reaction">label: methyl orange\nreaction: ' + mo + '>>' + mo + '</code></pre>'
    document.body.appendChild(host)
    mod.enhanceChemBlocks(host)
    await new Promise((r) => setTimeout(r, 2500))
    const f = host.querySelector('.chem-figure')
    return f
      ? {
          state: f.dataset.state,
          arrow: Boolean(f.querySelector('.chem-arrow-line')),
          parts: f.querySelectorAll('.chem-part').length,
          svg: f.querySelectorAll('.chem-canvas svg').length
        }
      : { missing: true }
  })
  ok('左右相同：不画箭头，只画一个结构', same && !same.arrow && same.svg === 1, JSON.stringify(same))

  // 没有 >> 的 reaction 块（单分子）：也不该报“反应式需要 反应物>>产物”
  const single = await page.evaluate(async () => {
    const mod = await import('/chem.js')
    const host = document.createElement('div')
    host.id = 'chem-single'
    host.innerHTML = '<pre><code class="language-reaction">label: ethanol\nreaction: CCO</code></pre>'
    document.body.appendChild(host)
    mod.enhanceChemBlocks(host)
    await new Promise((r) => setTimeout(r, 2000))
    const f = host.querySelector('.chem-figure')
    return f ? { state: f.dataset.state, svg: f.querySelectorAll('.chem-canvas svg').length, text: f.textContent.slice(0, 40) } : { missing: true }
  })
  ok('reaction 块只写一个分子 → 按结构显示，不报错', single && single.svg === 1 && single.state === 'done', JSON.stringify(single))

  // 占位条件（-、—、无）不渲染成孤零零的横杠
  const placeholder = await page.evaluate(async () => {
    const mod = await import('/chem.js')
    const host = document.createElement('div')
    host.id = 'chem-ph'
    host.innerHTML = '<pre><code class="language-reaction">label: ph\nreaction: CCO>>CC\nconditions: -</code></pre>'
    document.body.appendChild(host)
    mod.enhanceChemBlocks(host)
    await new Promise((r) => setTimeout(r, 2000))
    const f = host.querySelector('.chem-figure')
    return f ? { cond: Boolean(f.querySelector('.chem-cond-arrow')), text: f.textContent.replace(/\s+/g, ' ').slice(0, 60) } : { missing: true }
  })
  ok('占位条件“-”不渲染', placeholder && placeholder.cond === false, JSON.stringify(placeholder))
}

console.log('\n=== 4.7 Fischer 投影 / 楔形兼容 ===')
{
  const fisher = await page.evaluate(async () => {
    const mod = await import('/chem.js')
    const host = document.createElement('div')
    host.id = 'chem-fischer'
    host.style.width = '520px'
    const pre = document.createElement('pre')
    const code = document.createElement('code')
    code.className = 'language-fischer'
    code.textContent = [
      'label: D-glucose',
      'smiles: OC[C@@H](O)[C@@H](O)[C@H](O)[C@H](O)C=O',
      'top: CH2OH',
      'bottom: CHO',
      'H | OH',
      'HO | H',
      'H | OH',
      'H | OH'
    ].join('\n')
    pre.appendChild(code)
    host.appendChild(pre)
    document.body.appendChild(host)
    mod.enhanceChemBlocks(host)
    await new Promise((r) => setTimeout(r, 1500))
    const f = host.querySelector('.chem-figure')
    const svg = f?.querySelector('svg')
    if (!svg) return { missing: true, state: f?.dataset.state }
    const lines = [...svg.querySelectorAll('.chem-fischer-bond')]
    const vertical = lines.filter((l) => Math.abs(+l.getAttribute('x1') - +l.getAttribute('x2')) < 0.5)
    const horizontal = lines.filter((l) => Math.abs(+l.getAttribute('y1') - +l.getAttribute('y2')) < 0.5)
const vert = vertical[0]
    const vertLen = vert ? Math.abs(+vert.getAttribute('y2') - +vert.getAttribute('y1')) : 0
    const horizLen = horizontal[0] ? Math.abs(+horizontal[0].getAttribute('x2') - +horizontal[0].getAttribute('x1')) : 0
    const rows = [...svg.querySelectorAll('.chem-fischer-text')].map((t) => t.textContent)
    const caps = [...svg.querySelectorAll('.chem-fischer-cap')].map((t) => t.textContent)
    const ink = getComputedStyle(svg).color
    return {
      state: f.dataset.state,
      style: f.dataset.style,
      isFischer: svg.classList.contains('chem-fischer'),
      vertical: vertical.length,
      horizontal: horizontal.length,
      rows,
      caps,
      vertLen,
      horizLen,
      rowCount: 4,
      ink,
      w: Math.round(svg.getBoundingClientRect().width),
      copyBtn: Boolean(f.querySelector('.chem-copy'))
    }
  })
  ok('Fischer：渲染成功', fisher && !fisher.missing && fisher.state === 'done', JSON.stringify(fisher))
  ok('Fischer：style=fischer 且是自绘 SVG', fisher?.style === 'fischer' && fisher?.isFischer === true, JSON.stringify(fisher))
  ok('Fischer：一条竖链 + 每行两条横键', fisher?.vertical === 1 && fisher?.horizontal === 8, JSON.stringify(fisher))
  ok('Fischer：键长采用紧凑网格（横键 40px，竖链 200px）', fisher?.horizLen === 40 && fisher?.vertLen === 200, JSON.stringify({ horizLen: fisher?.horizLen, vertLen: fisher?.vertLen }))
ok('Fischer：上下端基团正确', (fisher?.caps || []).join(',') === 'CH2OH,CHO', (fisher?.caps || []).join(','))
  // 端基的"连接原子"要对准竖线：CH2OH/CHO 的连接原子在首字母，文字左边缘应贴着竖线
  {
    const capAlign = await page.evaluate(() => {
      const svg = document.querySelector('#chem-fischer svg')
      if (!svg) return null
      const line = [...svg.querySelectorAll('.chem-fischer-bond')].find((l) => Math.abs(+l.getAttribute('x1') - +l.getAttribute('x2')) < 0.5)
      const lineX = line ? +line.getAttribute('x1') : 0
      const caps = [...svg.querySelectorAll('.chem-fischer-cap')].map((c) => {
        const b = c.getBBox()
        return { text: c.textContent, left: Math.round(b.x), right: Math.round(b.x + b.width) }
      })
      return { lineX: Math.round(lineX), caps }
    })
    const dTop = Math.abs((capAlign?.caps?.[0]?.left || 0) - (capAlign?.lineX || 0))
    const dBottom = Math.abs((capAlign?.caps?.[1]?.left || 0) - (capAlign?.lineX || 0))
    ok('Fischer：端基连接原子对准竖线（≤10px）', dTop <= 10 && dBottom <= 10, JSON.stringify(capAlign))
  }

  // 自动上下标：CH2OH 的 2、NH2 的 2 都应该是下标；SO4^2- 的 2- 是上标
  const marks = await page.evaluate(async () => {
    const svg = document.querySelector('#chem-fischer svg')
    const tspans = [...(svg?.querySelectorAll('tspan') || [])].map((t) => ({
      text: t.textContent,
      dy: t.getAttribute('dy'),
      size: t.getAttribute('font-size')
    }))
    const host = document.createElement('div')
    host.id = 'chem-fischer-charge'
    host.style.width = '520px'
    const pre = document.createElement('pre')
    const code = document.createElement('code')
    code.className = 'language-fischer'
    code.textContent = 'label: 电荷\nsmiles: CCO\ntop: SO4^2-\nbottom: CuSO4·5H2O\nNH3+ | COO-'
    pre.appendChild(code)
    host.appendChild(pre)
    document.body.appendChild(host)
    const mod = await import('/chem.js')
    mod.enhanceChemBlocks(host)
    await new Promise((r) => setTimeout(r, 1500))
    const svg2 = host.querySelector('svg.chem-fischer')
    const t2 = [...(svg2?.querySelectorAll('tspan') || [])].map((t) => ({
      text: t.textContent,
      dy: t.getAttribute('dy'),
      size: t.getAttribute('font-size')
    }))
    return { tspans, t2, labelTexts: [...(svg2?.querySelectorAll('text') || [])].map((x) => x.textContent) }
  })
  ok('Fischer：CH2OH 的 2 渲染为下标', marks.tspans.some((s) => s.text === '2' && s.dy === '3.2' && s.size === '9.5'), JSON.stringify(marks.tspans.slice(0, 6)))
  ok('Fischer：SO4^2- 的 2 与 - 是上标', marks.t2.filter((s) => s.dy === '-4.2').length >= 2, JSON.stringify(marks.t2.slice(0, 8)))
  ok('Fischer：水合物 ·5 不当下标', marks.labelTexts.includes('CuSO4·5H2O') && !marks.t2.some((s) => s.text === '5' && s.dy === '3.2'), JSON.stringify(marks.labelTexts))
ok('Fischer：四行左右基团都在', (fisher?.rows || []).length === 8, (fisher?.rows || []).join(','))
  // 横竖等长：竖线总长 / (行数+1) 应等于横键长度
  const unitV = (fisher?.vertLen || 0) / ((fisher?.rowCount || 4) + 1)
  ok('Fischer：横键与竖键等长（±1px）', Math.abs(unitV - (fisher?.horizLen || 0)) <= 1, `竖单位=${unitV} 横=${fisher?.horizLen}`)
  ok('Fischer：墨色是深色（白卡片上可读）', /rgb\(3[0-9], |rgb\(2[0-9], /i.test(fisher?.ink || ''), fisher?.ink)
  ok('Fischer：仍带复制 SMILES', fisher?.copyBtn === true)

  // 没给 rows：回退楔形，不报错
  const fallback = await page.evaluate(async () => {
    const mod = await import('/chem.js')
    const host = document.createElement('div')
    host.id = 'chem-fischer-fb'
    host.style.width = '520px'
    const pre = document.createElement('pre')
    const code = document.createElement('code')
    code.className = 'language-fischer'
    code.textContent = 'label: 回退测试\nsmiles: C[C@@H](N)C(=O)O'
    pre.appendChild(code)
    host.appendChild(pre)
    document.body.appendChild(host)
    mod.enhanceChemBlocks(host)
    await new Promise((r) => setTimeout(r, 2500))
    const f = host.querySelector('.chem-figure')
    const svg = f?.querySelector('svg')
    return {
      state: f?.dataset.state,
      style: f?.dataset.style,
      isFischer: Boolean(svg?.classList.contains('chem-fischer')),
      hasWedgeSvg: Boolean(svg && !svg.classList.contains('chem-fischer')),
      note: f?.querySelector('.chem-error')?.textContent || ''
    }
  })
  ok('Fischer 缺 rows：回退楔形且不报错', fallback?.style === 'wedge' && fallback?.hasWedgeSvg === true, JSON.stringify(fallback))
  ok('Fischer 缺 rows：提示已改用楔形式', String(fallback?.note || '').includes('楔形式'), fallback?.note)

  // 基团朝向：左侧要写成连接原子靠右（NH2 → H2N），且键端要贴住文字
  const oriented = await page.evaluate(async () => {
    const mod = await import('/chem.js')
    const host = document.createElement('div')
    host.id = 'chem-fischer-orient'
    host.style.width = '520px'
    const pre = document.createElement('pre')
    const code = document.createElement('code')
    code.className = 'language-fischer'
    code.textContent = 'label: L-alanine\nsmiles: C[C@H](N)C(=O)O\ntop: COOH\nbottom: CH3\nNH2 | H'
    pre.appendChild(code)
    host.appendChild(pre)
    document.body.appendChild(host)
    mod.enhanceChemBlocks(host)
    await new Promise((r) => setTimeout(r, 1500))
    const svg = host.querySelector('svg')
    if (!svg) return { missing: true }
    const texts = [...svg.querySelectorAll('.chem-fischer-text')]
    const leftText = texts[0]
    const leftBond = [...svg.querySelectorAll('.chem-fischer-bond')].find(
      (l) => Math.abs(+l.getAttribute('y1') - +l.getAttribute('y2')) < 0.5 && +l.getAttribute('x1') < +l.getAttribute('x2')
    )
    const tb = leftText?.getBBox()
    const bondEnd = leftBond ? +leftBond.getAttribute('x1') : 0
    const textRight = tb ? tb.x + tb.width : 0
    return {
      labels: texts.map((t) => t.textContent),
      leftIsReversed: texts[0]?.textContent === 'H2N',
      rightIsNormal: texts[1]?.textContent === 'H',
      gap: tb ? Math.round(textRight - bondEnd) : null
    }
  })
  ok('Fischer：左侧 NH2 自动写成 H2N', oriented?.leftIsReversed === true, JSON.stringify(oriented))
  ok('Fischer：右侧基团保持正常写法', oriented?.rightIsNormal === true, JSON.stringify(oriented))
  ok('Fischer：键端贴住基团文字（间隙 ≤2px）', oriented?.gap !== null && Math.abs(oriented.gap) <= 2, 'gap=' + oriented?.gap)
}

console.log('\n=== 4.8 函数图（plot 块）===')
{
  const plotReqs = []
  page.on('request', (r) => { if (/vendor\/jsxgraph\/jxg\.js/.test(r.url())) plotReqs.push(r.url()) })
  await page.evaluate(async () => {
    const mod = await import('/plot.js')
    window.__plotMod = mod
    const host = document.createElement('div')
    host.id = 'plot-host'
    host.innerHTML =
      '<pre><code class="language-plot">{"x":[-6,6],"y":[-2,4],"curves":[{"fn":"sin(x)","label":"sin x"},{"fn":"x^2/4","label":"x^2/4"}]}</code></pre>' +
      '<pre><code class="language-plot">{"x":[-4,4],"y":[-4,4],"curves":[{"eq":"x^2+y^2=4","label":"circle"}]}</code></pre>' +
      '<pre><code class="language-plot">{"curves":[{"fn":"alert(1)"}]}</code></pre>'
    document.body.appendChild(host)
    mod.enhancePlotBlocks(host)
  })

  let info = null
  for (let i = 0; i < 40; i++) {
    await sleep(250)
    info = await page.evaluate(() => {
      const figs = [...document.querySelectorAll('#plot-host .plot-figure')]
      if (figs.filter((f) => f.dataset.state === 'done').length < 2) return null
      return {
        figs: figs.length,
        boards: document.querySelectorAll('#plot-host .plot-figure svg').length,
        legends: [...document.querySelectorAll('#plot-host .plot-legend')].map((x) => x.textContent),
        errors: [...document.querySelectorAll('#plot-host .plot-error')].map((e) => e.textContent),
        keptPre: Boolean(document.querySelector('#plot-host .plot-error + pre')),
        strokes: [...document.querySelectorAll('#plot-host .plot-figure svg path')].map((p) => p.getAttribute('stroke')).filter(Boolean),
        implicitPaths: figs[1]?.querySelectorAll('svg path').length || 0
      }
    })
    if (info) break
  }
  ok('plot 块渲染成图（2 个）', (info?.boards || 0) >= 2, JSON.stringify(info?.boards))
  ok('显式函数画出两条曲线（颜色区分）', (info?.strokes || []).includes('#6d8dff') && (info?.strokes || []).includes('#f59e0b'), JSON.stringify((info?.strokes || []).slice(0, 8)))
  ok('隐函数（圆）画出来了', (info?.implicitPaths || 0) >= 3, String(info?.implicitPaths))
  ok('图例显示 label', (info?.legends || []).includes('sin x') && (info?.legends || []).includes('circle'), JSON.stringify(info?.legends))
  ok('非法表达式降级为错误提示', (info?.errors || []).some((e) => e.includes('不支持')), JSON.stringify(info?.errors))
  ok('非法块保留原始代码', info?.keptPre === true)
  ok('JSXGraph 只加载一次', plotReqs.length === 1, String(plotReqs.length))

  // 交互：按住拖动平移 / 滚轮以中心为锚点缩放
  await page.evaluate(() => document.querySelector('#plot-host .plot-figure')?.scrollIntoView({ block: 'center' }))
  await sleep(400)
  const start = await page.evaluate(() => {
    const fig = document.querySelector('#plot-host .plot-figure')
    const board = fig.__board
    const canvas = fig.querySelector('.plot-canvas')
    const r = canvas.getBoundingClientRect()
    const [x1, y1, x2, y2] = board.getBoundingBox()
    return { cx: (x1 + x2) / 2, cy: (y1 + y2) / 2, w: Math.abs(x2 - x1), x: r.x + r.width / 2, y: r.y + r.height / 2, scrollY: window.scrollY }
  })
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(start.x + 90, start.y + 40, { steps: 8 })
  await page.mouse.up()
  await sleep(300)
  const afterDrag = await page.evaluate(() => {
    const [x1, y1, x2, y2] = document.querySelector('#plot-host .plot-figure').__board.getBoundingBox()
    return { cx: (x1 + x2) / 2, cy: (y1 + y2) / 2, w: Math.abs(x2 - x1) }
  })
  ok('按住拖动可以平移', Math.abs(afterDrag.cx - start.cx) > 0.1 || Math.abs(afterDrag.cy - start.cy) > 0.1, JSON.stringify({ start, afterDrag }))
  ok('平移不改缩放', Math.abs(afterDrag.w - start.w) < 0.05, JSON.stringify({ before: start.w, after: afterDrag.w }))

  await page.mouse.move(start.x + 30, start.y + 20)
  await page.mouse.wheel({ deltaY: -400 })
  await sleep(300)
  const zoomed = await page.evaluate(() => {
    const [x1, y1, x2, y2] = document.querySelector('#plot-host .plot-figure').__board.getBoundingBox()
    return { cx: (x1 + x2) / 2, cy: (y1 + y2) / 2, w: Math.abs(x2 - x1), scrollY: window.scrollY }
  })
  ok('滚轮以当前中心为原点缩放', Math.abs(zoomed.cx - afterDrag.cx) < 0.05 && Math.abs(zoomed.cy - afterDrag.cy) < 0.05, JSON.stringify({ afterDrag, zoomed }))
  ok('缩放确实改变了比例', zoomed.w < afterDrag.w * 0.8, JSON.stringify({ before: afterDrag.w, after: zoomed.w }))
  ok('滚轮缩放不滚动页面', zoomed.scrollY === start.scrollY, JSON.stringify({ before: start.scrollY, after: zoomed.scrollY }))

  const freed = await page.evaluate(async () => {
    const old = document.querySelector('#plot-host .plot-figure')
    const board = old?.__board
    old?.remove()
    const host2 = document.createElement('div')
    host2.id = 'plot-host2'
    host2.innerHTML = '<pre><code class="language-plot">{"curves":[{"fn":"cos(x)"}]}</code></pre>'
    document.body.appendChild(host2)
    window.__plotMod.enhancePlotBlocks(host2)
    await new Promise((r) => setTimeout(r, 800))
    return { oldFreed: !board || !board.containerObj?.isConnected }
  })
  ok('重渲染时释放旧 board', freed.oldFreed === true, JSON.stringify(freed))
}

console.log('\n=== 4.5b 反应写进 smiles 块 ===')
{
  const rxn = await page.evaluate(async () => {
    const mod = await import('/chem.js')
    const host = document.createElement('div')
    host.id = 'chem-smiles-rxn'
    host.style.width = '900px'
    const pre = document.createElement('pre')
    const code = document.createElement('code')
    code.className = 'language-smiles'
    code.textContent = [
      'reaction: OC(=O)CCCCCCCC/C=C\\CCCCCCCCCC>>OC(=O)CCCCCCCCCCCCCCCCCCC',
      'label: 油酸加氢生成硬脂酸',
      'reagents: H2, Ni'
    ].join('\n')
    pre.appendChild(code)
    host.appendChild(pre)
    document.body.appendChild(host)
    mod.enhanceChemBlocks(host)
    await new Promise((r) => setTimeout(r, 3500))
    const fig = host.querySelector('.chem-figure')
    return {
      hasFigure: Boolean(fig),
      kind: fig?.dataset.kind,
      state: fig?.dataset.state,
      preLeft: Boolean(host.querySelector('pre')),
      arrows: fig ? fig.querySelectorAll('.chem-rxn-arrow, .chem-arrow').length : 0,
      label: fig?.querySelector('.chem-label')?.textContent || '',
      text: fig?.textContent || '',
      agentsHtml: fig?.querySelector('.chem-agents')?.innerHTML || '',
      err: fig?.querySelector('.chem-error')?.textContent || ''
    }
  })
  ok('smiles 块里的 reaction: 会被画成反应式', rxn?.hasFigure === true && rxn?.kind === 'reaction' && rxn?.state === 'done', JSON.stringify(rxn))
  ok('反应式有箭头', (rxn?.arrows || 0) > 0, JSON.stringify({ arrows: rxn?.arrows, err: rxn?.err }))
  ok('原代码块已被替换', rxn?.preLeft === false, JSON.stringify(rxn))
  ok('试剂 H2/Ni 出现在图上', /H2|Ni/.test(rxn?.text || ''), (rxn?.text || '').slice(0, 60))
  ok('箭头上的 H2 渲染成下标', /H<sub>2<\/sub>/.test(rxn?.agentsHtml || ''), rxn?.agentsHtml)
}

console.log('\n=== 4.5c 无语言标记的化学块也能识别 ===')
{
  const r = await page.evaluate(async () => {
    const mod = await import('/chem.js?v=smoke')
    const host = document.createElement('div')
    host.id = 'chem-sniff'
    host.innerHTML =
      '<pre><code>label: 偶合反应\nreaction: Oc1ccccc1.C1=CC=CC=C1[N+]#N>>Oc1ccc(/N=N/c2ccccc2)cc1\nconditions: pH 8~9, 0 °C</code></pre>' +
      '<pre><code class="language-python">label: 不是化学\nreaction: print(1) >> 2</code></pre>'
    document.body.appendChild(host)
    mod.enhanceChemBlocks(host)
    const start = Date.now()
    let fig = null
    while (Date.now() - start < 12000) {
      await new Promise((res) => setTimeout(res, 300))
      fig = host.querySelector('.chem-figure')
      if (fig && fig.dataset.state && fig.dataset.state !== 'rendering') break
    }
    return {
      fig: Boolean(fig),
      kind: fig?.dataset.kind || '',
      state: fig?.dataset.state || '',
      parts: fig?.querySelectorAll('.chem-part svg').length || 0,
      pythonKept: Boolean(host.querySelector('code.language-python'))
    }
  })
  ok('无语言的反应块被识别成化学图', r.fig && r.kind === 'reaction' && r.state !== 'error' && r.parts >= 2, JSON.stringify(r))
  ok('python 块不会被误判', r.pythonKept === true, JSON.stringify(r))
}

console.log('\n=== 4.5d 裸 SMILES 写在 text 块里也能识别 ===')
{
  const r = await page.evaluate(async () => {
    const mod = await import('/chem.js?v=bare')
    const host = document.createElement('div')
    host.id = 'chem-bare'
    host.innerHTML =
      '<pre><code class="language-text">[NH3+]CC(=O)O</code></pre>' +
      '<pre><code class="language-text">CCO</code></pre>' +
      '<pre><code class="language-text">hello world</code></pre>' +
      '<pre><code class="language-text">(a)</code></pre>'
    document.body.appendChild(host)
    mod.enhanceChemBlocks(host)
    const start = Date.now()
    while (Date.now() - start < 12000) {
      await new Promise((res) => setTimeout(res, 300))
      const figs = host.querySelectorAll('.chem-figure')
      if (figs.length >= 2 && [...figs].every((f) => f.dataset.state && f.dataset.state !== 'rendering')) break
    }
    const figs = [...host.querySelectorAll('.chem-figure')]
    return {
      figs: figs.length,
      states: figs.map((f) => f.dataset.state),
      parts: figs.map((f) => f.querySelectorAll('svg').length),
      keptCode: host.querySelectorAll('pre').length,
      keptTexts: [...host.querySelectorAll('pre code')].map((c) => c.textContent)
    }
  })
  ok('text 块里的 [NH3+]CC(=O)O 和 CCO 都被识别成结构图', r.figs === 2 && r.parts.every((n) => n >= 1), JSON.stringify(r))
  ok('普通文本和 (a) 仍保留代码块', r.keptCode === 2 && r.keptTexts.some((t) => t.includes('hello world')) && r.keptTexts.some((t) => t.includes('(a)')), JSON.stringify(r))
}

console.log('\n=== 4.6 单分子朝向 / 空间利用率 ===')
{
  // 甲基橙：线性分子，理想是“氮氮双键水平”，横向占满卡片
  const mo = await page.evaluate(async () => {
    const mod = await import('/chem.js')
    const host = document.createElement('div')
    host.id = 'chem-mo'
    host.style.width = '520px'
    host.innerHTML = '<pre><code class="language-smiles">label: methyl orange\nCN(C)c1ccc(/N=N/c2ccccc2)cc1</code></pre>'
    document.body.appendChild(host)
    mod.enhanceChemBlocks(host)
    await new Promise((r) => setTimeout(r, 2500))
    const f = host.querySelector('.chem-figure')
    const svg = f?.querySelector('.chem-canvas svg')
    if (!svg) return { missing: true }
    const r = svg.getBoundingClientRect()
    const fr = f.getBoundingClientRect()
    return {
      w: Math.round(r.width),
      h: Math.round(r.height),
      aspect: Math.round((r.width / r.height) * 100) / 100,
      figH: Math.round(fr.height),
      state: f.dataset.state
    }
  })
  ok('单个分子渲染成功', mo && !mo.missing && mo.state === 'done', JSON.stringify(mo))
  ok('线性分子是横向的（宽高比 ≥ 2.5）', mo?.aspect >= 2.5, 'aspect=' + mo?.aspect)
  ok('横向填满可用宽度（≥ 400px）', mo?.w >= 400, 'w=' + mo?.w)
  ok('卡片高度不再被竖排撑长（≤ 260px）', mo?.figH <= 260, 'figH=' + mo?.figH)

  // 紧凑分子：不应被强行拉横，也不该超过高度上限
  const compact = await page.evaluate(async () => {
    const mod = await import('/chem.js')
    const host = document.createElement('div')
    host.id = 'chem-compact'
    host.style.width = '520px'
    host.innerHTML =
      '<pre><code class="language-smiles">label: adamantane\nC1C2CC3CC1CC(C2)C3</code></pre>'
    document.body.appendChild(host)
    mod.enhanceChemBlocks(host)
    await new Promise((r) => setTimeout(r, 2500))
    const f = host.querySelector('.chem-figure')
    const svg = f?.querySelector('.chem-canvas svg')
    if (!svg) return { missing: true }
    const r = svg.getBoundingClientRect()
    return { w: Math.round(r.width), h: Math.round(r.height), aspect: Math.round((r.width / r.height) * 100) / 100, state: f.dataset.state }
  })
  ok('紧凑分子渲染成功', compact && !compact.missing && compact.state === 'done', JSON.stringify(compact))
  ok('紧凑分子不会被压成细长条', compact?.aspect >= 0.6 && compact?.aspect <= 2.2, 'aspect=' + compact?.aspect)
  ok('紧凑分子高度受上限约束（≤ 420px）', compact?.h <= 420, 'h=' + compact?.h)

  // 窄容器：不能溢出
  const narrow = await page.evaluate(async () => {
    const mod = await import('/chem.js')
    const host = document.createElement('div')
    host.id = 'chem-narrow'
    host.style.width = '240px'
    host.innerHTML = '<pre><code class="language-smiles">label: methyl orange\nCN(C)c1ccc(/N=N/c2ccccc2)cc1</code></pre>'
    document.body.appendChild(host)
    mod.enhanceChemBlocks(host)
    await new Promise((r) => setTimeout(r, 2000))
    const svg = host.querySelector('.chem-canvas svg')
    if (!svg) return { missing: true }
    const r = svg.getBoundingClientRect()
    return { w: Math.round(r.width), h: Math.round(r.height) }
  })
  ok('窄容器里也不溢出（宽度 ≤ 可用宽度）', narrow && !narrow.missing && narrow.w <= 240, JSON.stringify(narrow))

  // 横平竖直：所有键线必须落在 0° 或 ±60° 方向（偏差 ≤1.5°），不能整体歪几度
  const axis = await page.evaluate(async () => {
    const mod = await import('/chem.js')
    const host = document.createElement('div')
    host.style.width = '520px'
    host.innerHTML = '<pre><code class="language-smiles">label: methyl orange\nCN(C)c1ccc(/N=N/c2ccccc2)cc1</code></pre>'
    document.body.appendChild(host)
    mod.enhanceChemBlocks(host)
    await new Promise((r) => setTimeout(r, 2500))
    const svg = host.querySelector('.chem-canvas svg')
    if (!svg) return { missing: true }
    const norm = (a) => {
      const m = ((a % 90) + 90) % 90
      return Math.min(m, 90 - m)
    }
    const devs = []
    for (const p of svg.querySelectorAll('path')) {
      const n = (p.getAttribute('d') || '').match(/-?\d+(?:\.\d+)?/g)?.map(Number) || []
      if (n.length < 4) continue
      devs.push(norm((Math.atan2(n[3] - n[1], n[2] - n[0]) * 180) / Math.PI))
    }
    if (!devs.length) return { missing: true }
    const aligned = devs.filter((d) => d < 1).length
    // 到最近晶格方向（0 或 30）的距离；SVG 坐标只保留 1 位小数，短键会有 ~1° 噪声
    const offLattice = devs.map((d) => Math.min(d, Math.abs(d - 30)))
    return {
      count: devs.length,
      alignedPct: Math.round((aligned / devs.length) * 100),
      worstOffLattice: Math.round(Math.max(...offLattice) * 10) / 10
    }
  })
  ok('拿到键线几何', axis && !axis.missing, JSON.stringify(axis))
  ok('有足够多的键是水平/垂直的（≥25%）', axis?.alignedPct >= 25, 'aligned=' + axis?.alignedPct + '%')
  ok('其余键都在 ±60° 晶格方向上（偏差 ≤4°）', axis?.worstOffLattice <= 4, 'worst=' + axis?.worstOffLattice)

  // 线性稠环（蒽）：必须横着摆（之前被摆成 30° 斜的，宽高比只有 1.4）
  const anthracene = await page.evaluate(async () => {
    const mod = await import('/chem.js')
    const host = document.createElement('div')
    host.style.width = '520px'
    host.innerHTML = '<pre><code class="language-smiles">label: anthracene\nc1ccc2cc3ccccc3cc2c1</code></pre>'
    document.body.appendChild(host)
    mod.enhanceChemBlocks(host)
    await new Promise((r) => setTimeout(r, 2500))
    const svg = host.querySelector('.chem-canvas svg')
    if (!svg) return { missing: true }
    const r = svg.getBoundingClientRect()
    return { w: Math.round(r.width), h: Math.round(r.height), aspect: Math.round((r.width / r.height) * 100) / 100 }
  })
  ok('蒽是横着的（宽高比 ≥ 2.0）', anthracene?.aspect >= 2.0, JSON.stringify(anthracene))

  // 只为“变宽”而旋转是不允许的：rotate 只能是 ±20° 内的小倾角纠正
  const rots = await page.evaluate(() =>
    ['chem-mo', 'chem-compact', 'chem-narrow'].map((id) => document.querySelector('#' + id + ' .chem-figure')?.dataset.rotate)
  )
  const off = (v) => {
    const n = Number(v)
    if (!Number.isFinite(n)) return null
    const a = Math.abs(n) % 360
    return Math.min(a, 360 - a)
  }
  const bad = rots.map(off).filter((v) => v !== null && v > 20)
  ok('方向只做小倾角纠正，不为变宽而旋转（|rotate| ≤ 20°）', bad.length === 0, JSON.stringify(rots))
}

console.log('\n=== 5. 搜索 / 高亮层不吃点击 ===')
{
  await page.keyboard.down('Control')
  await page.keyboard.press('f')
  await page.keyboard.up('Control')
  await sleep(300)
  ok('Ctrl+F 打开搜索并聚焦', (await ae()) === 'search-input', await ae())
  await page.keyboard.type('第二段')
  await sleep(500)
  const hits = await page.evaluate(() => document.querySelectorAll('.search-hit').length)
  ok('搜索命中并画出高亮', hits > 0, 'hits=' + hits)
  const pe = await page.evaluate(() => {
    const el = document.querySelector('.search-hit')
    return el ? getComputedStyle(el).pointerEvents : null
  })
  ok('高亮层 pointer-events:none（不挡选中文字）', pe === 'none', pe)
  await page.keyboard.press('Escape')
  await sleep(300)
  ok('Esc 关搜索后不抢焦点', (await ae()) !== 'q', await ae())
}

console.log('\n=== 6. 输入框自增高 ===')
{
  const h = await page.evaluate(() => {
    const q = document.querySelector('#q')
    q.value = '这是一段很长的问题。'.repeat(30)
    q.dispatchEvent(new Event('input', { bubbles: true }))
    return q.getBoundingClientRect().height
  })
  ok('长文本时输入框变高', h > 60, 'height=' + h)
  await page.evaluate(() => {
    const q = document.querySelector('#q')
    q.value = ''
    q.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

console.log('\n=== 7. 焦点规则：只有点输入框才聚焦 ===')
{
  // 点各种按钮/空白：都不应该把焦点搬进输入框
  for (const [name, sel] of [
    ['点「联网」', '#btn-web'],
    ['点「缩放+」', '#btn-zoom-in'],
    ['点「导出」', '#btn-export'],
    ['点输入框上方空白', '#composer .composer-foot']
  ]) {
    const hit = await click(sel)
    if (!hit) {
      ok(name + ' 后不抢焦点', false, '按钮不存在')
      continue
    }
    ok(name + ' 后焦点不在输入框', (await ae()) !== 'q', await ae())
  }
  await click('#btn-web') // 关掉联网
  const treeBox = await page.evaluate(() => {
    const r = document.querySelector('#tree').getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + 20 }
  })
  await page.mouse.click(treeBox.x, treeBox.y)
  await sleep(300)
  ok('点追问树空白后焦点不在输入框', (await ae()) !== 'q', await ae())

  // 点输入框：唯一入口
  const qb = await page.evaluate(() => {
    const r = document.querySelector('#q').getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  await page.mouse.click(qb.x, qb.y)
  await sleep(200)
  ok('点输入框后焦点在输入框', (await ae()) === 'q', await ae())
  await page.keyboard.type('焦点测试')
  const typed = await page.evaluate(() => document.querySelector('#q').value)
  ok('点输入框后可以正常打字', typed.includes('焦点测试'), typed)
  await page.evaluate(() => {
    const q = document.querySelector('#q')
    q.value = ''
    q.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

console.log('\n=== 8. 设置弹窗 ===')
{
  await click('#btn-settings')
  await sleep(200)
  ok('设置打开', await page.evaluate(() => !document.querySelector('#settings').hidden))
  await click('#cfg-cancel')
  await sleep(300)
  ok('关设置后不自动抢焦点', (await ae()) !== 'q', await ae())
}

console.log('\n=== 9. 分组操作：重命名 / 合并 / 解散 ===')
{
  const importDoc = async (name, text) => {
    const r = await fetch(`${BASE}/api/import`, {
      method: 'POST',
      headers: { ...CLIENT, 'x-filename': name, 'content-type': 'text/plain' },
      body: text
    })
    return (await r.json()).doc
  }
  const post = async (p, body) => {
    const r = await fetch(`${BASE}${p}`, {
      method: 'POST',
      headers: { ...CLIENT, 'content-type': 'application/json' },
      body: JSON.stringify(body)
    })
    return { status: r.status, json: await r.json().catch(() => ({})) }
  }
  const docs = []
  for (let i = 0; i < 4; i++) docs.push(await importDoc(`grp-${i}.txt`, `分组测试文档 ${i}。\n`.repeat(2)))
  const gA = await post('/api/group', { name: '甲组', docIds: [docs[0].id, docs[1].id] })
  const gB = await post('/api/group', { name: '乙组', docIds: [docs[2].id, docs[3].id] })
  ok('准备：两个分组已建', gA.status === 200 && gB.status === 200, JSON.stringify([gA.status, gB.status]))

  await page.reload({ waitUntil: 'load' })
  await sleep(1200)
  await page.evaluate(() => {
    const w = document.querySelector('#welcome')
    if (w) w.hidden = true
  })
  await sleep(200)
  const rows0 = await page.$$eval('.doc-group', (els) => els.map((e) => ({ gid: e.dataset.gid, name: e.querySelector('.g-name')?.textContent, more: Boolean(e.querySelector('.g-more')) })))
  ok('分组行渲染 + 都有 ⋯ 按钮', rows0.length === 2 && rows0.every((r) => r.more), JSON.stringify(rows0))

  // 菜单
  await page.evaluate(() => document.querySelector('.doc-group .g-more')?.click())
  await sleep(200)
  const menu = await page.$$eval('.g-menu button', (bs) => bs.map((b) => b.textContent))
  ok('菜单有重命名/合并/解散', menu.join(',') === '重命名,合并到…,解散组', JSON.stringify(menu))

  // 重命名
  await page.evaluate(() => [...document.querySelectorAll('.g-menu button')].find((b) => b.textContent === '重命名')?.click())
  await sleep(200)
  ok('重命名出现输入框', Boolean(await page.$('.doc-group .g-rename')))
  await page.evaluate(() => {
    const el = document.querySelector('.doc-group .g-rename')
    el.value = '甲组改名'
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  await sleep(1200)
  const names = await page.$$eval('.doc-group .g-name', (els) => els.map((e) => e.textContent))
  ok('重命名生效', names.includes('甲组改名'), JSON.stringify(names))

  // 合并
  await page.evaluate(() => document.querySelector('.doc-group .g-more')?.click())
  await sleep(200)
  await page.evaluate(() => [...document.querySelectorAll('.g-menu button')].find((b) => b.textContent === '合并到…')?.click())
  await sleep(500)
  const banner = await page.$eval('.merge-head', (e) => e.textContent).catch(() => '')
  const targets = await page.$$eval('.g-merge-into', (bs) => bs.length)
  ok('合并模式：提示 + 一个目标按钮', banner.includes('正在合并') && targets === 1, JSON.stringify({ banner, targets }))
  await page.evaluate(() => document.querySelector('.g-merge-into')?.click())
  await sleep(500)
  await page.evaluate(() => document.querySelector('#confirm-ok')?.click())
  await sleep(1500)
  const merged = await page.$$eval('.doc-group', (els) => els.map((e) => ({ name: e.querySelector('.g-name')?.textContent, count: e.querySelector('.g-count')?.textContent })))
  ok('合并后只剩一个组且文档合并', merged.length === 1 && merged[0].count === '4', JSON.stringify(merged))

  // Esc 取消合并模式
  await page.evaluate(() => document.querySelector('.doc-group .g-more')?.click())
  await sleep(200)
  await page.evaluate(() => [...document.querySelectorAll('.g-menu button')].find((b) => b.textContent === '合并到…')?.click())
  await sleep(400)
  await page.keyboard.press('Escape')
  await sleep(300)
  ok('Esc 退出合并模式', (await page.$('.merge-head')) === null)
  ok('退出后 ⋯ 按钮恢复', (await page.$$eval('.g-more', (bs) => bs.length)) === 1)

  // 解散
  await page.evaluate(() => document.querySelector('.doc-group .g-more')?.click())
  await sleep(200)
  await page.evaluate(() => [...document.querySelectorAll('.g-menu button')].find((b) => b.textContent === '解散组')?.click())
  await sleep(500)
  await page.evaluate(() => document.querySelector('#confirm-ok')?.click())
  await sleep(1500)
  ok('解散后没有分组', (await page.$$eval('.doc-group', (els) => els.length)) === 0)
  const st = await (await fetch(`${BASE}/api/state`)).json()
  ok('服务端分组已清空', !st.groups || st.groups.length === 0, JSON.stringify(st.groups))
}

console.log('\n=== 10. 树视图：模型短标题 + 点击定位 ===')
{
  // 先造一条比较长的追问链（10 个节点），让右侧需要滚动
  const docId = await page.evaluate(() => document.querySelector('.doc-item')?.dataset.id)
  let parentId = null
  for (let i = 0; i < 10; i++) {
    const res = await fetch(`${BASE}/api/ask`, {
      method: 'POST',
      headers: { ...CLIENT, 'content-type': 'application/json' },
      body: JSON.stringify({ docId, question: `链条问题 ${i + 1}`, parentId, anchor: { kind: 'doc', page: 1, quote: '' } })
    })
    const txt = await res.text()
    parentId = [...txt.matchAll(/"id":"([0-9a-f]{12})"/g)][0]?.[1]
  }
  // 打开文档，再用 UI 问一个问题（验证回答完成后自动生成标题）
  await page.evaluate(() => document.querySelector('.doc-item')?.click())
  await sleep(1200)
  await page.click('#q')
  await page.keyboard.type('这段在讲什么？')
  await page.keyboard.press('Enter')
  await sleep(3500)

  await page.evaluate(() => document.querySelector('#btn-treeview')?.click())
  await sleep(2500)
  const tv = await page.evaluate(() => ({
    open: !document.querySelector('#treeview').hidden,
    blocks: [...document.querySelectorAll('.tv-node')].map((d) => ({
      text: d.querySelector('.tv-q')?.textContent || '',
      hasQuote: Boolean(d.querySelector('.tv-quote')),
      nid: d.dataset.nid
    }))
  }))
  ok('树视图能打开', tv.open === true)
  ok('块里是短标题（不是原问题）', tv.blocks.length > 0 && tv.blocks[0].text.length > 0 && tv.blocks[0].text.length <= 20, JSON.stringify(tv.blocks))
  ok('块里不再有第二段（整篇文档/引用）', tv.blocks.every((b) => !b.hasQuote), JSON.stringify(tv.blocks))
ok('短标题来自模型（模拟摘要）', tv.blocks.some((b) => b.text.includes('模拟摘要')), JSON.stringify(tv.blocks.map((b) => b.text)))
  // 推理模型会把 token 花在 reasoning 上：预算给太小会返回空 content（v181 实测踩过）
  ok('标题请求的 max_tokens 足够（≥200）', (lastTitleBody?.max_tokens || 0) >= 200, String(lastTitleBody?.max_tokens))

  // 把右侧滚到底，再点第一个块：应该滚回顶部那一条
  await page.evaluate(() => { document.querySelector('#tree').scrollTop = 999999 })
  await sleep(200)
  const scrollBefore = await page.evaluate(() => Math.round(document.querySelector('#tree').scrollTop))
  const box = await page.evaluate(() => {
    const t = [...document.querySelectorAll('.tv-node')][0]
    const r = t.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), nid: t.dataset.nid }
  })
  await page.mouse.click(box.x, box.y)
  await sleep(500)
  const after = await page.evaluate((nid) => {
    const el = document.querySelector(`.node[data-id="${nid}"]`)
    const card = el?.querySelector(':scope > .node-card')
    const r = card?.getBoundingClientRect()
    return {
      tvHidden: document.querySelector('#treeview').hidden,
      flashed: el?.classList.contains('tv-flash') || false,
      scrollAfter: Math.round(document.querySelector('#tree').scrollTop),
      cardTop: r ? Math.round(r.top) : null,
      cardInView: r ? r.top > 60 && r.bottom < 900 : false
    }
  }, box.nid)
  ok('点块后树视图关闭', after.tvHidden === true, JSON.stringify(after))
  ok('点块后滚回对应回答（从底部滚到顶部）', after.scrollAfter < scrollBefore - 100, JSON.stringify({ scrollBefore, after }))
  ok('点块后目标卡片在视口内', after.cardInView === true, JSON.stringify(after))
  ok('点块后高亮对应回答', after.flashed === true, JSON.stringify(after))
}

console.log('\n=== 11. 侧栏收起/展开过渡动画 ===')
{
  // CI 的 runner 可能开启了「减少动画」，此时 transition 被 CSS 关掉，跳过动画断言
  const reducedMotion = await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  if (reducedMotion) {
    ok('系统开启减少动画：跳过过渡断言', true)
  } else {
  // 先确保是展开状态
  const collapsedNow = await page.evaluate(() => document.querySelector('#app').classList.contains('collapsed'))
  if (collapsedNow) {
    await page.evaluate(() => document.querySelector('#btn-sidebar')?.click())
    await sleep(400)
  }
  const collapse = []
  await page.evaluate(() => document.querySelector('#btn-sidebar')?.click())
  for (let i = 0; i < 6; i++) {
    collapse.push(await page.evaluate(() => Math.round(document.querySelector('#library').getBoundingClientRect().width)))
    await sleep(45)
  }
  ok('收起有过渡（出现中间宽度）', collapse.some((w) => w > 15 && w < 200), JSON.stringify(collapse))
  const expand = []
  await page.evaluate(() => document.querySelector('#btn-sidebar')?.click())
  for (let i = 0; i < 6; i++) {
    expand.push(await page.evaluate(() => Math.round(document.querySelector('#library').getBoundingClientRect().width)))
    await sleep(45)
  }
  ok('展开有过渡（出现中间宽度）', expand.some((w) => w > 15 && w < 200), JSON.stringify(expand))
  const finallyW = await page.evaluate(() => Math.round(document.querySelector('#library').getBoundingClientRect().width))
  ok('展开后回到正常宽度', finallyW > 180, String(finallyW))
  }
}

await browser.close()
mock.close()

console.log('\n=== 结果 ===')
ok('全程没有 JS 报错', pageErrors.length === 0, pageErrors.slice(0, 5).join(' | '))
console.log(`通过 ${pass} 项，失败 ${fails.length} 项`)
if (fails.length) {
  for (const f of fails) console.log('  - ' + f)
  process.exitCode = 1
}
await fsp.rm(DATA, { recursive: true, force: true }).catch(() => {})
setTimeout(() => process.exit(process.exitCode || 0), 200)
