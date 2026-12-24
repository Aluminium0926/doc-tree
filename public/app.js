import { enhanceChemBlocks } from './chem.js?v=1.5.2'
import { enhancePlotBlocks } from './plot.js?v=1.5.2'
import { $, esc, trunc, formatTokens, usageLine } from './modules/util.js'
import { renderMarkdown, enhanceCodeBlocks } from './modules/markdown.js'
import { apiFetch, apiJson, apiStream, uploadFile, fileUrl, exportUrl } from './modules/api.js'
import { readSSE } from './modules/sse.js'
import { S, EFFORT_IDS, EFFORT_LABELS, UI_VERSION, APP_VERSION, RELEASES_API, RELEASES_PAGE } from './modules/state.js'
import { toast, setStatus, uiConfirm, confirmRemove, updateChip, paintRange, readImageForAsk, autoGrowComposer } from './modules/ui.js'
import { openSearch, closeSearch, bindSearch, setSearchDeps } from './modules/search.js'
import { parkTree, treeAnchor, restoreTree, renderTree, appendNodeEl, refreshNodeEl, syncTreeMeta, locate, syncTreeGap, setTreeDeps } from './modules/tree.js'

// 静态资源基址：兼容「根路径」和「子路径部署」（如 GitHub Pages /doc-tree/）
const VENDOR = new URL('./vendor/', import.meta.url).href

// search 模块只依赖 gotoPage（函数声明已提升）
setSearchDeps({ gotoPage })
setTreeDeps({ resumeNode, currentPage, gotoPage })

// 屏蔽鼠标侧键（X1/X2，button 3/4）的浏览器前进/后退：阅读时误触不应离开当前文档。
for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'auxclick']) {
  window.addEventListener(
    type,
    (e) => {
      if (e.button === 3 || e.button === 4) {
        e.preventDefault()
        e.stopPropagation()
      }
    },
    { capture: true, passive: false }
  )
}


let refitTimer = 0
let resizeTimer = 0
let buildingPdf = false
const renderTasks = new WeakMap()
const pageResources = new WeakMap()
const DEFAULT_LEFT = 244
const DEFAULT_RIGHT = 460

/* ================= 页面配色 ================= */
function initTheme() {
  const pop = $('#theme-pop')
  const btn = $('#btn-theme')
  if (!pop || !btn || !window.DTTheme) return

  let cur = window.DTTheme.load()
  const colorEl = $('#tp-color')
  const hexEl = $('#tp-hex')
  const gradEl = $('#tp-grad')
  const angleEl = $('#tp-angle')
  const angleV = $('#tp-angle-v')
  const alphaEl = $('#tp-alpha')
  const alphaV = $('#tp-alpha-v')
  const angleRow = $('#tp-angle-row')

  const sync = () => {
    colorEl.value = cur.color
    hexEl.textContent = cur.color
    gradEl.checked = Boolean(cur.gradient)
    angleEl.value = cur.angle
    angleV.textContent = cur.angle + '°'
    alphaEl.value = cur.alpha
    alphaV.textContent = cur.alpha + '%'
    document
      .querySelectorAll('#tp-presets button')
      .forEach((b) => b.classList.toggle('on', b.dataset.color.toLowerCase() === String(cur.color).toLowerCase()))
    angleRow.classList.toggle('tp-angle-off', !cur.gradient)
    pop.querySelectorAll('input[type="range"]').forEach(paintRange)
  }

  const commit = (patch, persist = true) => {
    cur = { ...cur, ...patch }
    window.DTTheme.apply(cur)
    if (persist) window.DTTheme.save(cur)
    sync()
  }

  btn.addEventListener('click', (e) => {
    e.stopPropagation()
    pop.hidden = !pop.hidden
    if (!pop.hidden) sync()
  })
  $('#tp-close').addEventListener('click', () => (pop.hidden = true))
  document.addEventListener('mousedown', (e) => {
    if (!pop.hidden && !pop.contains(e.target) && !btn.contains(e.target)) pop.hidden = true
  })
  colorEl.addEventListener('input', () => commit({ color: colorEl.value }))
  document.querySelectorAll('#tp-presets button').forEach((b) => b.addEventListener('click', () => commit({ color: b.dataset.color })))
  gradEl.addEventListener('change', () => commit({ gradient: gradEl.checked }))
  angleEl.addEventListener('input', () => commit({ angle: Number(angleEl.value) }))
  alphaEl.addEventListener('input', () => commit({ alpha: Number(alphaEl.value) }))
  $('#tp-reset').addEventListener('click', () => {
    cur = window.DTTheme.reset()
    sync()
  })
  sync()
}


function verParts(v) {
  return String(v || '').replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0)
}

function cmpVer(a, b) {
  const A = verParts(a)
  const B = verParts(b)
  for (let i = 0; i < 3; i++) {
    const d = (A[i] || 0) - (B[i] || 0)
    if (d) return d
  }
  return 0
}

let latestTag = ''

async function checkUpdate() {
  try {
    if (localStorage.getItem('dt:verCheckOff') === '1') return
    const res = await fetch(RELEASES_API, { headers: { accept: 'application/vnd.github+json' } })
    if (!res.ok) return
    const list = await res.json()
    localStorage.setItem('dt:verCheckAt', String(Date.now()))
    const tags = list
      .filter((r) => !r.draft && !r.prerelease)
      .map((r) => r.tag_name)
      .filter((x) => /^v\d+\.\d+\.\d+$/.test(x))
    if (!tags.length) return
    tags.sort(cmpVer)
    const latest = tags[tags.length - 1]
    if (cmpVer(latest, 'v' + APP_VERSION) <= 0) return
    if (localStorage.getItem('dt:skipVersion') === latest) return
    latestTag = latest
    const el = $('#update-text')
    if (el) {
      el.innerHTML = `当前版本 ${UI_VERSION}（${APP_VERSION}），最新版本 <b>${latest}</b>。
        官方版本永远免费，不需要向任何人付费购买。`
    }
    const u = $('#update')
    if (u) u.hidden = false
  } catch {}
}

function closeUpdate(go) {
  const u = $('#update')
  if (u) u.hidden = true
  if ($('#update-skip')?.checked && latestTag) localStorage.setItem('dt:skipVersion', latestTag)
  if (go) window.open(latestTag ? `${RELEASES_PAGE}/tag/${latestTag}` : RELEASES_PAGE, '_blank', 'noopener')
}

function initUpdateCheck() {
  $('#update-later')?.addEventListener('click', () => closeUpdate(false))
  $('#update-go')?.addEventListener('click', () => closeUpdate(true))
  const w = $('#welcome')
  if (!w || w.hidden) setTimeout(() => checkUpdate(), 2000)
}

function maybeWelcome() {
  const m = $('#welcome')
  if (!m) return
  const seen = S.flags?.welcomeSeen === true || localStorage.getItem('dt:seenWelcome') === '1'
  if (seen) return

  const ver = $('#welcome-ver')
  if (ver) ver.textContent = `当前版本 ${UI_VERSION} · ${APP_VERSION}`
  const start = $('#welcome-start')
  const guide = $('#welcome-guide')
  const showGuide = (on) => {
    start.hidden = on
    guide.hidden = !on
  }
  m.hidden = false
  showGuide(false)

  const markSeen = async (openCfg) => {
    try {
      localStorage.setItem('dt:seenWelcome', '1')
    } catch {}
    try {
      await apiFetch('/api/flags', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ welcomeSeen: true })
      })
    } catch {}
    m.hidden = true
    if (openCfg) {
      openSettings()
      setTimeout(() => $('#cfg-key')?.focus(), 260)
    }
    setTimeout(() => checkUpdate(), 600)
  }

  $('#welcome-newbie').onclick = () => showGuide(true)
  $('#welcome-havekey').onclick = () => markSeen(true)
  $('#welcome-guide-back').onclick = () => showGuide(false)
  $('#welcome-open-ds').onclick = () => window.open('https://platform.deepseek.com/api_keys', '_blank', 'noopener')
  $('#welcome-guide-done').onclick = () => markSeen(true)
}

async function init() {
  bind()
  initUpdateCheck()

  initTheme()
  applySavedWidths()
  const savedLeft = localStorage.getItem('dt:left')
  // 窄窗口首次打开时默认收起左栏，避免一进来就三栏挤在一起；用户手动展开后会记住
  if (savedLeft === null && window.innerWidth < 980) setLeftCollapsed(true, false)
  else setLeftCollapsed(savedLeft === '1', false)
  if (await loadStateWithRetry()) {
    renderLibrary()
    if (S.docs.some(d => !d.hidden && d.kind === 'pdf')) preparePdf().catch(() => {})
    maybeWelcome()
  }
  const qs = new URLSearchParams(location.search)
  const want = qs.get('doc') || localStorage.getItem('dt:last')
  if (want && S.docs.some((d) => d.id === want)) openDoc(want)
}

init()

function setLeftCollapsed(v, persist = true) {
  const app = $('#app')
  const wasCollapsed = app.classList.contains('collapsed')
  const [, , rNow] = currentCols()
  app.classList.toggle('collapsed', v)
  if (persist) localStorage.setItem('dt:left', v ? '1' : '0')

  applySavedWidths()

  clearTimeout(refitTimer)
  refitTimer = setTimeout(refitPdf, 280)
}

function applySavedWidths(fromCurrent = false) {
  const W = window.innerWidth
  const collapsed = $('#app').classList.contains('collapsed')
  const cols = fromCurrent ? currentCols() : null

  let l = fromCurrent && !collapsed ? cols[0] : Number(localStorage.getItem('dt:leftw')) || DEFAULT_LEFT
  let r = fromCurrent ? cols[2] : Number(localStorage.getItem('dt:rightw')) || DEFAULT_RIGHT
  const minViewer = 320

  // 窄窗口先限制右栏占比，否则收起左栏后文档区仍然很窄
  if (W < 1180) r = Math.min(r, Math.max(280, Math.round(W * 0.38)))
  // 再压缩右栏，保证文档区至少 320px
  r = Math.min(r, Math.max(260, Math.min(900, W - (collapsed ? 0 : l) - minViewer)))
  r = Math.max(260, r)
  // 再压缩左栏
  l = Math.min(l, Math.max(180, Math.min(460, W - r - minViewer)))
  l = Math.max(180, l)

  // 收起时也要把 --left 归零，让过渡从当前宽度平滑收回去
  $('#app').style.setProperty('--left', (collapsed ? 0 : l) + 'px')
  $('#app').style.setProperty('--right', r + 'px')
}

function currentCols() {
  return getComputedStyle($('#app'))
    .gridTemplateColumns.split(' ')
    .map((v) => parseFloat(v))
}


// 追问树底部留白 = 输入框高度，保证最后一行（含操作按钮）不被悬浮卡片挡住

function bindResizers() {
  const rightStrips = [$('#resizer-in')].filter(Boolean)
  const syncComposerGap = () => {
    const c = $('#composer')
    if (!c) return
    const gap = Math.round(c.offsetHeight + 10) + 'px'
    for (const rz of rightStrips) rz.style.bottom = gap
    syncTreeGap()
  }
  syncComposerGap()
  if (window.ResizeObserver && $('#composer')) {
    new ResizeObserver(syncComposerGap).observe($('#composer'))
  }
  window.addEventListener('resize', syncComposerGap)

  const attach = (el, side) => {
    if (!el) return
    el.addEventListener('mousedown', (e) => {
      // 输入框（含思考强度滑块）范围内一律不算拖分栏
      const composer = $('#composer')
      if (composer) {
        const c = composer.getBoundingClientRect()
        if (e.clientX >= c.left - 4 && e.clientX <= c.right + 4 && e.clientY >= c.top - 4 && e.clientY <= c.bottom + 4) return
      }
      if (e.target instanceof Element && e.target.closest('#composer')) return
      startResize(side, e)
    })
    el.addEventListener('dblclick', () => {
      $('#app').style.setProperty(side === 'left' ? '--left' : '--right', (side === 'left' ? DEFAULT_LEFT : DEFAULT_RIGHT) + 'px')
      localStorage.removeItem(side === 'left' ? 'dt:leftw' : 'dt:rightw')
      refitPdf()
    })
  }

  attach($('#resizer-left'), 'left')
  attach($('#resizer-in'), 'right')
}

function startResize(side, e) {
  const app = $('#app')
  if (side === 'left' && app.classList.contains('collapsed')) return
  e.preventDefault()

  const el = side === 'right' ? ($('#resizer-in') || $('#resizer-right')) : $(`#resizer-${side}`)
  if (!el) return
  const [l0, , r0] = currentCols()
  const x0 = e.clientX
  el.classList.add('dragging')
  app.classList.add('resizing')
  document.body.classList.add('col-resizing')

  const move = (ev) => {
    const W = window.innerWidth
    if (side === 'left') {
      const maxL = Math.max(180, Math.min(460, W - r0 - 320))
      const w = Math.min(maxL, Math.max(180, l0 + ev.clientX - x0))
      app.style.setProperty('--left', w + 'px')
    } else {
      const maxR = Math.max(260, Math.min(900, W - l0 - 320))
      const w = Math.min(maxR, Math.max(260, r0 + x0 - ev.clientX))
      app.style.setProperty('--right', w + 'px')
    }
  }
  const up = () => {
    el.classList.remove('dragging')
    app.classList.remove('resizing')
    document.body.classList.remove('col-resizing')
    window.removeEventListener('mousemove', move)
    window.removeEventListener('mouseup', up)
    const [l, , r] = currentCols()
    if (!app.classList.contains('collapsed')) localStorage.setItem('dt:leftw', Math.round(l))
    localStorage.setItem('dt:rightw', Math.round(r))
    refitPdf()
  }
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', up)
}

// 左栏宽度变化后重排 PDF，避免只是多出一片空白
function pageScale() {
  return S.baseScale * (S.zoom || 1)
}

function rotationNow() {
  return ((S.rotation % 360) + 360) % 360
}

function pageDims(p) {
  const s = pageScale()
  const w = p?.w || 792
  const h = p?.h || 612
  return rotationNow() % 180 === 0
    ? { w: Math.floor(w * s), h: Math.floor(h * s) }
    : { w: Math.floor(h * s), h: Math.floor(w * s) }
}

async function refitPdf() {
  if (!S.doc || S.doc.kind !== 'pdf' || !S.pdf) return
  const pw = S.doc.pages?.[0]?.w
  if (!pw) return
  const avail = $('#page-scroll').clientWidth - 64
  const next = Math.max(0.35, Math.min(2.4, avail / pw))
  if (Math.abs(next - S.baseScale) < 0.004) return
  S.baseScale = next
  await relayoutPages()
}

// 缩放或窗口变化后，按新比例重排并重绘已渲染的页
let relayoutBusy = false
let relayoutAgain = false

async function relayoutPages() {
  if (!S.doc || S.doc.kind !== 'pdf' || !S.pdf) return
  if (buildingPdf) {
    relayoutAgain = true
    return
  }
  if (relayoutBusy) {
    relayoutAgain = true
    return
  }
  relayoutBusy = true

  const sc = $('#page-scroll')
  const maxScroll = Math.max(0, sc.scrollHeight - sc.clientHeight)
  const ratio = maxScroll > 0 ? sc.scrollTop / maxScroll : 0

  try {
    for (const el of document.querySelectorAll('.page')) {
      const n = +el.dataset.page
      const d = pageDims(S.doc.pages[n - 1])
      el.style.width = d.w + 'px'
      el.style.height = d.h + 'px'
      const layer = el.querySelector('.textLayer')
      if (!layer) continue
      layer.style.width = d.w + 'px'
      layer.style.height = d.h + 'px'
      const canvas = el.querySelector('canvas')
      if (canvas.width > 0 && canvas.width !== 300) {
        await drawPage(n, el)
      }
    }
  } finally {
    relayoutBusy = false
    const max2 = Math.max(0, sc.scrollHeight - sc.clientHeight)
    sc.scrollTop = Math.round(ratio * max2)
    scheduleHeal(0)
    if (relayoutAgain) {
      relayoutAgain = false
      relayoutPages()
    }
  }
}


function checkStaleServer() {
  const el = $('#stale')
  if (!el) return
  const v = S.serverVersion
  const isWeb = window.DT_LOCAL === true
  if (!isWeb && !v) {
    $('#stale-text').textContent = '当前界面已更新，但服务端仍在运行旧代码（未返回版本号）。请完全退出应用后重新打开——Ctrl+R 只刷新界面，不会重载服务端。'
    el.hidden = false
    return
  }
  if (!v || v === APP_VERSION) {
    el.hidden = true
    return
  }
  $('#stale-text').textContent = `服务端版本 ${v}，界面版本 ${APP_VERSION}：代码已更新，但服务端还在用旧版本。请完全退出应用后重新打开（Ctrl+R 只刷新界面，不会重载服务端）。`
  el.hidden = false
}

async function loadStateWithRetry() {
  let last = null
  for (let i = 0; i < 6; i++) {
    try {
      await loadState()
      return true
    } catch (e) {
      last = e
      setStatus('数据加载失败，正在重试 ' + (i + 1) + '/6…')
      await new Promise((r) => setTimeout(r, 700))
    }
  }
  setStatus('')
  toast('数据加载失败：' + (last?.message || '服务端未响应') + '。请完全退出应用后重新打开。', 'error')
  return false
}

async function loadState() {
  const res = await apiFetch('/api/state')
  if (!res.ok) throw new Error('服务端返回 ' + res.status)
  const r = await res.json()
  if (!Array.isArray(r.docs)) throw new Error('返回数据不完整')
  S.docs = r.docs
  S.groups = r.groups || []
  S.ocr = Array.isArray(r.ocr) ? r.ocr : []
  S.flags = r.flags || {}
  S.cfg = r.config || {}
  S.serverVersion = r.serverVersion || ''
  if (!S.cfg.hasKey) setStatus('未配置 API Key')
  const savedEffort = EFFORT_IDS.indexOf(S.cfg.effort)
  const i = savedEffort >= 0 ? savedEffort : Math.max(0, EFFORT_IDS.indexOf('high'))
  S.cfg.effort = EFFORT_IDS[i]
  $('#effort').value = i
  $('#effort-label').textContent = EFFORT_LABELS[i]
  paintRange($('#effort'))
  checkStaleServer()
}

/* 应用内确认框：替代 window.confirm()。
 *
 * 为什么不用原生 confirm：Electron 里原生模态框会打断渲染进程的输入法上下文，
 * 关掉之后中文输入法就上不了屏（能粘贴、能删字，就是打不进汉字）。
 * 应用内模态框没有这个问题，顺便还能跟整体样式统一。 */

const NO_ASK_REMOVE = 'dt:noAskRemove'

/* ================= 左侧文档库 ================= */
function docRow(d, inGroup) {
  const el = document.createElement('div')
  const active = S.doc && S.doc.id === d.id
  el.className = 'doc-item' + (active ? ' active' : '') + (inGroup ? ' in-group' : '') + (S.selecting && !inGroup ? ' selecting' : '')
  el.dataset.id = d.id
  const check = S.selecting && !inGroup ? `<span class="doc-check${S.selected.has(d.id) ? ' on' : ''}"></span>` : ''
  el.innerHTML = `${check}<span class="doc-ico" data-kind="${esc(d.kind)}">${esc((d.kind || '?').toUpperCase())}</span>
    <span class="t" title="${esc(d.title)}">${esc(d.title)}</span>
    ${S.selecting ? '' : (inGroup ? '<button class="ungroup" title="移出组（提问树留给这份文档）">移出</button>' : '') + '<button class="x" title="移出列表（保留提问树）">✕</button>'}`
  el.addEventListener('click', (e) => {
    if (e.target.closest('button')) return
    if (S.selecting && !inGroup) {
      if (S.selected.has(d.id)) S.selected.delete(d.id)
      else S.selected.add(d.id)
      renderLibrary()
      updateGroupBar()
      return
    }
    openDoc(d.id)
  })
  el.querySelector('.ungroup')?.addEventListener('click', async (e) => {
    e.stopPropagation()
    const g = (S.groups || []).find((x) => x.docIds.includes(d.id))
    if (!g) return
    const r = await apiFetch('/api/group/update', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: g.id, remove: [d.id] })
    })
    const j = await r.json().catch(() => ({}))
    await loadState()
    renderLibrary()
    if (!r.ok) return toast(j.error || '移出失败')
    toast(j.dissolved ? '组只剩 1 份，已自动解散，提问树已保留' : `已把《${d.title}》移出组`)
  })
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault()
    openKbMenu(el, d.id)
  })
  el.querySelector('.x')?.addEventListener('click', async (e) => {
    e.stopPropagation()
    if (!(await confirmRemove(d.title))) return
    await apiFetch(`/api/doc/${d.id}`, { method: 'DELETE' })
    if (S.doc && S.doc.id === d.id) resetViewer()
    await loadState()
    renderLibrary()
    toast('已移出列表，重新导入同一文件即可恢复')
  })
  return el
}

const expandedKb = new Set()
function renderLibrary() {
  const box = $('#doc-list')
  box.innerHTML = ''
  const visible = S.docs.filter(d => !d.hidden)
  const hidden = S.docs.filter(d => d.hidden)
  if (!visible.length && !hidden.length) {
    box.innerHTML = '<div class="tree-empty">还没有文档</div>'
    return
  }
  const byId = new Map(S.docs.map(d => [d.id, d]))
  function appendSources(key, ids) {
    if (S.selecting || S.mergeFrom) return
    const members = new Set(ids)
    const sources = new Set()
    for (const id of ids) {
      for (const source of byId.get(id)?.knowledge || []) {
        if (!members.has(source) && byId.has(source)) sources.add(source)
      }
    }
    if (!sources.size) {
      expandedKb.delete(key)
      return
    }
    const list = document.createElement('details')
    list.className = 'kb-refs'
    list.dataset.target = key
    list.open = expandedKb.has(key)
    const summary = document.createElement('summary')
    summary.textContent = '知识库 (' + sources.size + ')'
    list.append(summary)
    list.addEventListener('toggle', () => {
      if (!list.isConnected) return
      if (list.open) expandedKb.add(key)
      else expandedKb.delete(key)
    })
    // 引用只显示一层，互相引用也不会递归。
    for (const id of sources) {
      const button = document.createElement('button')
      button.className = 'ghost'
      button.textContent = button.title = byId.get(id).title
      button.addEventListener('click', () => openDoc(id))
      list.append(button)
    }
    box.append(list)
  }
  const groups = S.groups || []

  // 正在为文档/组勾选知识库：沿用建组的左侧勾选交互
  if (S.kbTarget) {
    const target = byId.get(S.kbTarget)
    const g = groups.find((x) => (x.docIds || []).includes(S.kbTarget))
    const head = document.createElement('div')
    head.className = 'lib-sel-head'
    head.textContent = g
      ? `为组「${g.name}」勾选知识库文档`
      : `为《${target?.title || '当前文档'}》勾选知识库文档`
    box.appendChild(head)
    const excluded = new Set(g ? g.docIds : [S.kbTarget])
    for (const d of visible) {
      if (excluded.has(d.id)) continue
      box.appendChild(docRow(d, false))
    }
    return
  }

  // 正在为某个组挑选文档：平铺所有候选（含其他组里的）
  if (S.groupTarget) {
    const g = groups.find((x) => x.id === S.groupTarget)
    const head = document.createElement('div')
    head.className = 'lib-sel-head'
    head.textContent = `选择要加入「${g ? g.name : '组'}」的文档`
    box.appendChild(head)
    for (const d of visible) {
      if (g && g.docIds.includes(d.id)) continue
      box.appendChild(docRow(d, false))
    }
    return
  }

  const groupedIds = new Set(groups.flatMap((g) => g.docIds))
  const rootDocs = visible.filter((d) => !groupedIds.has(d.id))

  if (S.mergeFrom) {
    const src = groups.find((x) => x.id === S.mergeFrom)
    const head = document.createElement('div')
    head.className = 'lib-sel-head merge-head'
    const label = document.createElement('span')
    label.textContent = `正在合并「${src ? src.name : ''}」：点目标组的「合并到此」`
    const cancel = document.createElement('button')
    cancel.className = 'link-btn'
    cancel.textContent = '取消'
    cancel.addEventListener('click', () => {
      S.mergeFrom = null
      renderLibrary()
    })
    head.append(label, cancel)
    box.appendChild(head)
  }

  for (const g of groups) {
    const members = g.docIds.map((id) => visible.find((d) => d.id === id)).filter(Boolean)
    if (!members.length) continue
    const open = !S.collapsedGroups.has(g.id)
    const row = document.createElement('div')
    row.className = 'doc-group'
    row.dataset.gid = g.id
    const mergeTarget = S.mergeFrom && S.mergeFrom !== g.id
    if (S.mergeFrom && S.mergeFrom === g.id) row.classList.add('merging')
    const actions = mergeTarget
      ? '<button class="g-merge-into" title="把正在合并的组并到这里">合并到此</button>'
      : '<button class="g-more" title="重命名 / 合并 / 解散">⋯</button><button class="g-add" title="移入文档">＋</button><button class="g-x" title="解散组">✕</button>'
    row.innerHTML = `<span class="g-chev">${open ? '▾' : '▸'}</span><span class="g-name" title="${esc(g.name)}">${esc(g.name)}</span><em class="g-count">${members.length}</em>${actions}`
    row.addEventListener('click', (e) => {
      if (e.target.closest('.g-x') || e.target.closest('.g-add') || e.target.closest('.g-more') || e.target.closest('.g-merge-into')) return
      if (S.mergeFrom) return
      if (S.collapsedGroups.has(g.id)) S.collapsedGroups.delete(g.id)
      else S.collapsedGroups.add(g.id)
      localStorage.setItem('dt:collapsedGroups', JSON.stringify([...S.collapsedGroups]))
      renderLibrary()
    })
    row.addEventListener('contextmenu', (e) => {
      if (e.target.closest('button')) return
      const first = members[0]
      if (!first) return
      e.preventDefault()
      openKbMenu(row, first.id)
    })
    row.querySelector('.g-name').addEventListener('dblclick', (e) => {
      e.stopPropagation()
      startRenameGroup(g)
    })
    row.querySelector('.g-add')?.addEventListener('click', (e) => {
      e.stopPropagation()
      startSelecting(g.id)
    })
    row.querySelector('.g-more')?.addEventListener('click', (e) => {
      e.stopPropagation()
      openGroupMenu(e.currentTarget, g)
    })
    row.querySelector('.g-merge-into')?.addEventListener('click', async (e) => {
      e.stopPropagation()
      await mergeGroupUI(S.mergeFrom, g)
    })
    row.querySelector('.g-x')?.addEventListener('click', async (e) => {
      e.stopPropagation()
      await dissolveGroupUI(g)
    })
    box.appendChild(row)
    if (open) {
      appendSources('group:' + g.id, g.docIds)
      for (const d of members) box.appendChild(docRow(d, true))
    }
  }

  for (const d of rootDocs) {
    box.appendChild(docRow(d, false))
    appendSources(d.id, [d.id])
  }

  if (hidden.length) {
    const collapsed = localStorage.getItem('dt:archCollapsed') === '1'
    const head = document.createElement('div')
    head.className = 'doc-arch-head'
    head.innerHTML = `<span>已移除（${hidden.length}）</span><span class="arch-chev">${collapsed ? '▸' : '▾'}</span>`
    head.title = collapsed ? '展开已移除的文档' : '折叠已移除的文档'
    head.addEventListener('click', () => {
      const next = localStorage.getItem('dt:archCollapsed') === '1' ? '0' : '1'
      localStorage.setItem('dt:archCollapsed', next)
      renderLibrary()
    })
    box.appendChild(head)
    for (const d of collapsed ? [] : hidden) {
      const el = document.createElement('div')
      el.className = 'doc-item archived'
      el.dataset.id = d.id
      el.innerHTML = `<span class="doc-ico" data-kind="${esc(d.kind)}">${esc((d.kind || '?').toUpperCase())}</span>
        <span class="t" title="${esc(d.title)}">${esc(d.title)}</span>
        <button class="restore" title="恢复到列表">↩</button>
        <button class="x" title="彻底删除（含提问树）">✕</button>`
      el.querySelector('.restore').addEventListener('click', async (e) => {
        e.stopPropagation()
        await apiFetch('/api/doc/restore', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: d.id }) })
        await loadState()
        renderLibrary()
      })
      el.querySelector('.x').addEventListener('click', async (e) => {
        e.stopPropagation()
        if (!(await uiConfirm(`彻底删除《${d.title}》及其提问树？\n此操作不可恢复。`, { title: '彻底删除', okText: '彻底删除' }))) return
        await apiFetch('/api/doc/purge', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: d.id }) })
        await loadState()
        renderLibrary()
      })
      box.appendChild(el)
    }
  }
}

function startRenameGroup(g) {
  const row = document.querySelector(`.doc-group[data-gid="${g.id}"]`)
  const nameEl = row?.querySelector('.g-name')
  if (!nameEl) return
  const input = document.createElement('input')
  input.className = 'g-rename'
  input.value = g.name
  input.maxLength = 24
  nameEl.replaceWith(input)
  input.focus()
  input.select()
  let done = false
  const finish = async (save) => {
    if (done) return
    done = true
    const val = input.value.trim()
    if (save && val && val !== g.name) {
      const r = await apiFetch('/api/group/update', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: g.id, name: val })
      })
      if (r.ok) toast('已重命名')
      await loadState()
    }
    renderLibrary()
  }
  input.addEventListener('keydown', (ev) => {
    ev.stopPropagation()
    if (ev.key === 'Enter') finish(true)
    else if (ev.key === 'Escape') finish(false)
  })
  input.addEventListener('blur', () => finish(true))
  input.addEventListener('click', (ev) => ev.stopPropagation())
}

async function dissolveGroupUI(g) {
  if (!(await uiConfirm(`解散「${g.name}」？\n提问树会复制给组内每份文档，内容不会丢。`, { title: '解散分组', okText: '解散' }))) return
  const r = await apiFetch('/api/group/dissolve', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: g.id }) })
  if (!r.ok) return toast('解散失败', 'error')
  await loadState()
  renderLibrary()
  toast('已解散，提问树已复制到各文档')
}

async function mergeGroupUI(fromId, to) {
  const from = (S.groups || []).find((x) => x.id === fromId)
  if (!from || !to) return
  const ok = await uiConfirm(`把「${from.name}」合并进「${to.name}」？\n文档与提问树都会并到目标组。`, { title: '合并分组', okText: '合并', danger: false })
  if (!ok) return
  const r = await apiFetch('/api/group/merge', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ from: fromId, to: to.id })
  })
  if (!r.ok) return toast('合并失败', 'error')
  S.mergeFrom = null
  await loadState()
  renderLibrary()
  toast('已合并分组')
}

function openGroupMenu(anchor, g) {
  document.querySelector('.g-menu')?.remove()
  const menu = document.createElement('div')
  menu.className = 'g-menu'
  menu.innerHTML = '<button data-act="rename">重命名</button><button data-act="merge">合并到…</button><button data-act="dissolve" class="danger">解散组</button>'
  document.body.appendChild(menu)
  const r = anchor.getBoundingClientRect()
  menu.style.left = Math.round(Math.min(r.left, window.innerWidth - 150)) + 'px'
  menu.style.top = Math.round(r.bottom + 4) + 'px'
  const close = () => {
    menu.remove()
    document.removeEventListener('pointerdown', onDoc, true)
    document.removeEventListener('keydown', onKey, true)
  }
  const onDoc = (e) => {
    if (!menu.contains(e.target)) close()
  }
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      close()
    }
  }
  setTimeout(() => {
    document.addEventListener('pointerdown', onDoc, true)
    document.addEventListener('keydown', onKey, true)
  }, 0)
  menu.addEventListener('click', async (e) => {
    const act = e.target.closest('button')?.dataset.act
    if (!act) return
    close()
    if (act === 'rename') startRenameGroup(g)
    else if (act === 'merge') {
      S.mergeFrom = g.id
      S.groupTarget = null
      cancelSelecting()
      renderLibrary()
    } else if (act === 'dissolve') await dissolveGroupUI(g)
  })
}

function openKbMenu(anchor, docId) {
  document.querySelector('.g-menu')?.remove()
  const menu = document.createElement('div')
  menu.className = 'g-menu kb-menu'
  const btn = document.createElement('button')
  btn.dataset.act = 'add-kb'
  btn.textContent = '添加知识库'
  menu.appendChild(btn)
  document.body.appendChild(menu)
  const r = anchor.getBoundingClientRect()
  menu.style.left = Math.round(Math.min(r.left, window.innerWidth - 190)) + 'px'
  menu.style.top = Math.round(r.bottom + 4) + 'px'
  const close = () => {
    menu.remove()
    document.removeEventListener('pointerdown', onDoc, true)
    document.removeEventListener('keydown', onKey, true)
  }
  const onDoc = (e) => {
    if (!menu.contains(e.target)) close()
  }
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      close()
    }
  }
  setTimeout(() => {
    document.addEventListener('pointerdown', onDoc, true)
    document.addEventListener('keydown', onKey, true)
  }, 0)
  btn.addEventListener('click', async () => {
    close()
    startKbSelecting(docId)
  })
}

function updateGroupBar() {
  const n = S.selected.size
  const c = $('#group-bar-count')
  if (c) c.textContent = `已选 ${n} 份`
  const btn = $('#group-create')
  if (btn) btn.disabled = n < (S.kbTarget ? 0 : S.groupTarget ? 1 : 2)
}

function startKbSelecting(docId) {
  closeKbPop()
  S.mergeFrom = null
  S.groupTarget = null
  S.kbTarget = docId
  S.selecting = true
  S.selected = new Set(knowledgeDocsFor(docId).map((d) => d.id))
  const bar = $('#group-bar')
  if (bar) bar.hidden = false
  const nameInput = $('#group-name')
  if (nameInput) nameInput.hidden = true
  const createBtn = $('#group-create')
  if (createBtn) createBtn.textContent = '保存知识库'
  $('#btn-group')?.classList.remove('on')
  updateGroupBar()
  renderLibrary()
}

function startSelecting(targetId = null) {
  S.mergeFrom = null
  S.kbTarget = null
  S.selecting = true
  S.groupTarget = targetId || null
  S.selected = new Set()
  const bar = $('#group-bar')
  if (bar) bar.hidden = false
  const nameInput = $('#group-name')
  if (nameInput) nameInput.hidden = Boolean(targetId)
  const createBtn = $('#group-create')
  if (createBtn) createBtn.textContent = targetId ? '加入组' : '创建组'
  $('#btn-group')?.classList.add('on')
  updateGroupBar()
  renderLibrary()
}

function cancelSelecting() {
  S.selecting = false
  S.groupTarget = null
  S.kbTarget = null
  S.selected = new Set()
  const bar = $('#group-bar')
  if (bar) bar.hidden = true
  const nameInput = $('#group-name')
  if (nameInput) nameInput.hidden = false
  const createBtn = $('#group-create')
  if (createBtn) createBtn.textContent = '创建组'
  $('#btn-group')?.classList.remove('on')
  renderLibrary()
}

async function createGroupFromSelection() {
  const ids = [...S.selected]
  const kbTarget = S.kbTarget
  if (kbTarget) {
    const r = await apiFetch('/api/knowledge/set', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ docId: kbTarget, docIds: ids })
    })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) return toast(j.error || '保存知识库失败', 'error')
    cancelSelecting()
    await loadState()
    renderLibrary()
    renderDocMeta()
    toast(ids.length ? `知识库已更新（${ids.length} 份）` : '已清空知识库')
    return
  }
  if (!ids.length) return toast('先选文档')
  const target = S.groupTarget
  if (target) {
    const r = await apiFetch('/api/group/update', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: target, add: ids })
    })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) return toast(j.error || '加入失败')
    cancelSelecting()
    await loadState()
    renderLibrary()
    toast(j.dissolved ? '组已解散' : `已加入 ${ids.length} 份文档`)
    return
  }
  if (ids.length < 2) return toast('至少选两份文档')
  const name = ($('#group-name')?.value || '').trim() || `组 ${(S.groups || []).length + 1}`
  const r = await apiFetch('/api/group', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, docIds: ids })
  })
  if (!r.ok) {
    const j = await r.json().catch(() => ({}))
    return toast(j.error || '创建失败')
  }
  cancelSelecting()
  await loadState()
  renderLibrary()
  toast(`已创建「${name}」，组内共享提问树`)
}

async function importFiles(files) {
  for (const f of files) {
    const ext = (f.name.match(/\.[^.]+$/) || [''])[0].toLowerCase()
    if (!/\.(pdf|docx?|md|markdown|txt|pptx?|png|jpe?g|webp|gif|bmp)$/.test(ext)) {
      toast(`暂不支持 ${ext || '这个格式'}，目前支持 PDF / Word / Markdown / TXT / PPT / PPTX / 图片`)
      continue
    }
    if (f.size > 150 * 1024 * 1024) {
      toast('文件超过 150MB，建议先压缩或导出成 PDF')
      continue
    }

    let target = f
    let converted = false
    if (window.DT_LOCAL && /\.(pptx?)$/i.test(ext)) {
      setStatus(`正在渲染 PPT：${f.name}`)
      try {
        const { convertPptToPdf } = await import('./src/ppt.js')
        const blob = await convertPptToPdf(f, (p) => {
          if (p?.percent != null) setStatus(`PPT 转换中… ${Math.round(p.percent)}%`)
        })
        target = new File([blob], f.name.replace(/\.[^.]+$/, '') + '.pdf', { type: 'application/pdf' })
        converted = true
      } catch (e) {
        console.warn('[ppt]', e)
        if (ext === '.ppt') {
          toast('PPT 转换失败：' + (e.message || e) + '，请先导出 PDF 再导入')
          setStatus('')
          continue
        }
        toast('PPT 版式转换失败，按文字导入：' + (e.message || e))
      }
    }

    setStatus(`解析中：${target.name}`)
    try {
      const r = await apiFetch('/api/import', {
        method: 'POST',
        headers: { 'x-filename': encodeURIComponent(target.name) },
        body: await target.arrayBuffer()
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || '导入失败')
      await loadState()
      renderLibrary()
      await openDoc(j.doc.id)
      setStatus(converted ? `已转换并导入 ${j.doc.pages} 页` : `已导入 ${j.doc.pages} 页`)
      setTimeout(() => setStatus(''), 3000)
    } catch (e) {
      toast(e.message)
      setStatus('')
    }
  }
}

/* ================= 打开文档 ================= */
function knowledgeTargetIds(docId = S.doc?.id) {
  if (!docId) return []
  const group = (S.groups || []).find((g) => (g.docIds || []).includes(docId))
  return group ? [...new Set(group.docIds || [])] : [docId]
}

// 当前文档/组的知识库：成员各自 knowledge 的并集，排除被参考文档自己。
function knowledgeDocsFor(docId = S.doc?.id) {
  const targets = knowledgeTargetIds(docId)
  const targetSet = new Set(targets)
  const out = new Map()
  for (const id of targets) {
    const d = (S.docs || []).find((x) => x.id === id)
    for (const source of Array.isArray(d?.knowledge) ? d.knowledge : []) {
      if (targetSet.has(source) || out.has(source)) continue
      const src = (S.docs || []).find((x) => x.id === source)
      if (src) out.set(source, src)
    }
  }
  return [...out.values()]
}

function renderDocMeta() {
  const el = $('#doc-meta')
  if (!el) return
  if (!S.doc) {
    el.textContent = ''
    return
  }
  const base =
    S.doc.kind === 'pdf'
      ? `${S.doc.pages.length} 页 · PDF`
      : S.doc.kind === 'image'
        ? (S.doc.pages?.[0]?.text ? `图片 · OCR ${S.doc.pages[0].text.length.toLocaleString()} 字` : '图片 · 未识别文字')
        : `${(S.doc.kind || '').toUpperCase()} · ${(S.doc.pages?.[0]?.text || '').length.toLocaleString()} 字`
  const n = (S.doc.instructions || []).length
  const kn = knowledgeDocsFor().length
  el.innerHTML = esc(base) + (n ? ` · <span class="meta-instr">指令 ${n}</span>` : '') + (kn ? ` · <span class="meta-kb">知识库 ${kn}</span>` : '')
}

function closeInstrPop() {
  const pop = $('#instr-pop')
  if (pop) pop.hidden = true
}

function openInstrPop() {
  if (!S.doc) return
  closeKbPop()
  const list = S.doc.instructions || []
  const pop = $('#instr-pop')
  const box = $('#instr-list')
  if (!pop || !box || !list.length) return
  box.innerHTML = ''
  list.forEach((text, i) => {
    const row = document.createElement('div')
    row.className = 'instr-item'
    const span = document.createElement('span')
    span.textContent = text
    const del = document.createElement('button')
    del.title = '删除这条指令'
    del.textContent = '✕'
    del.addEventListener('click', async (e) => {
      e.stopPropagation()
      const r = await apiFetch('/api/instruction/remove', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ docId: S.doc.id, index: i })
      })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) return toast(j.error || '删除失败', 'error')
      S.doc.instructions = j.instructions || []
      renderDocMeta()
      if (S.doc.instructions.length) openInstrPop()
      else closeInstrPop()
    })
    row.append(span, del)
    box.appendChild(row)
  })
  pop.hidden = false
  const r = $('#doc-meta').getBoundingClientRect()
  pop.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 300)) + 'px'
  pop.style.top = Math.min(r.bottom + 6, window.innerHeight - pop.offsetHeight - 12) + 'px'
}

async function clearInstructions() {
  if (!S.doc) return
  const r = await apiFetch('/api/instruction/remove', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ docId: S.doc.id, clear: true })
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) return toast(j.error || '清空失败', 'error')
  S.doc.instructions = []
  renderDocMeta()
  closeInstrPop()
  toast('已清除所有指令')
}

let kbOcrTimer = null

function stopKbOcrPoll() {
  if (kbOcrTimer) clearTimeout(kbOcrTimer)
  kbOcrTimer = null
}

function scheduleKbOcrPoll() {
  if (kbOcrTimer) return
  if (!(S.ocr || []).some((x) => x.status === 'queued' || x.status === 'running')) return
  kbOcrTimer = setTimeout(async () => {
    kbOcrTimer = null
    const pop = $('#kb-pop')
    if (!pop || pop.hidden) return
    try {
      const r = await apiFetch('/api/state')
      if (r.ok) {
        const j = await r.json()
        S.ocr = Array.isArray(j.ocr) ? j.ocr : []
        if (Array.isArray(j.docs)) S.docs = j.docs
        if (!pop.hidden) openKbPop()
      }
    } catch {}
    if (pop && !pop.hidden) scheduleKbOcrPoll()
  }, 1500)
}

function closeKbPop() {
  stopKbOcrPoll()
  const pop = $('#kb-pop')
  if (pop) pop.hidden = true
}

function openKbPop() {
  closeInstrPop()
  const pop = $('#kb-pop')
  const box = $('#kb-list')
  if (!pop || !box) return
  const list = knowledgeDocsFor()
  if (!list.length) {
    closeKbPop()
    return
  }
  box.innerHTML = ''
  list.forEach((d) => {
    const row = document.createElement('div')
    row.className = 'kb-item'
    const open = document.createElement('button')
    open.className = 'kb-open'
    open.title = '打开查看这份知识库文件'
    const title = document.createElement('span')
    title.textContent = d.title
    const meta = document.createElement('small')
    const ocr = (S.ocr || []).find((x) => x.docId === d.id)
    const ocrLabel =
      ocr?.status === 'queued'
        ? 'OCR 排队中'
        : ocr?.status === 'running'
          ? `OCR 中 ${ocr.done}/${ocr.total}`
          : ocr?.status === 'done'
            ? 'OCR 完成'
            : ocr?.status === 'error'
              ? 'OCR 失败'
              : ''
    meta.textContent = `${(d.kind || '').toUpperCase()} · ${d.pages || 0} 页${ocrLabel ? ' · ' + ocrLabel : ''}`
    if (ocr?.status === 'error' && ocr.error) open.title = 'OCR 失败：' + ocr.error
    open.append(title, meta)
    open.addEventListener('click', (e) => {
      e.stopPropagation()
      closeKbPop()
      openDoc(d.id)
    })
    const del = document.createElement('button')
    del.className = 'kb-del'
    del.title = '解除引用，保留原文档'
    del.textContent = '✕'
    del.addEventListener('click', async (e) => {
      e.stopPropagation()
      await removeKbDoc(d.id)
    })
    row.append(open, del)
    box.appendChild(row)
  })
  pop.hidden = false
  const r = $('#doc-meta').getBoundingClientRect()
  pop.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 320)) + 'px'
  pop.style.top = Math.min(r.bottom + 6, window.innerHeight - pop.offsetHeight - 12) + 'px'
  scheduleKbOcrPoll()
}

async function removeKbDoc(id) {
  if (!S.doc) return
  const r = await apiFetch('/api/knowledge/remove', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ docId: S.doc.id, id })
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) return toast(j.error || '移出知识库失败', 'error')
  await loadState()
  renderLibrary()
  renderDocMeta()
  if (knowledgeDocsFor().length) openKbPop()
  else closeKbPop()
  toast('已从知识库移除')
}

async function clearKnowledge() {
  if (!S.doc || !knowledgeDocsFor().length) return
  const isGroup = knowledgeTargetIds().length > 1
  if (!(await uiConfirm(isGroup ? '清空这个组的共用知识库？' : '清空当前文档的知识库？', { title: '清空知识库', okText: '清空' }))) return
  const r = await apiFetch('/api/knowledge/remove', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ docId: S.doc.id, clear: true })
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) return toast(j.error || '清空知识库失败', 'error')
  await loadState()
  renderLibrary()
  renderDocMeta()
  closeKbPop()
  toast('已清空知识库')
}

function resetViewer() {
  ++docOpenSeq
  originalDoc = originalRevision = null
  endDocSwitch()
  viewRestoring = false
  retireViewer(false)
  for (const entry of recentViews.values()) disposeView(entry)
  recentViews.clear()
  zoomPreviewZ = null
  const _pv = document.getElementById('pages')
  if (_pv) _pv.style.zoom = ''
  S.doc = null
  S.tree = { nodes: {} }
  pdfOwner = null
  S.pdf = null
  $('#pages').innerHTML = ''
  $('#doc-title').textContent = '未打开文档'
  $('#doc-meta').textContent = ''
  $('#hint').hidden = false
  renderTree()
}

let docOpenSeq = 0
let pdfOwner = null

/* 每个追问树同时最多一个流式任务；任务记来源文档、实际树标识和打开序号，
 * 事件只在「当前仍打开着同一棵树、且是同一次打开」时改界面。 */
const activeTreeTasks = new Map()
const shortLoadingKeys = new Set()
let taskSeq = 0

function treeKeyFor(docId) {
  const g = (S.groups || []).find((x) => (x.docIds || []).includes(docId))
  return g ? `group:${g.id}` : `doc:${docId}`
}

function currentTreeKey() {
  return S.doc ? treeKeyFor(S.doc.id) : ''
}

function activeTaskForCurrentView() {
  return activeTreeTasks.get(currentTreeKey()) || null
}

function isTaskCurrentView(task) {
  return Boolean(task && S.doc && task.treeKey === currentTreeKey() && task.openSeq === docOpenSeq)
}

function syncTaskButtons() {
  const task = activeTaskForCurrentView()
  S.busy = Boolean(task)
  S.abort = task?.controller || null
  const send = $('#btn-send')
  if (send) send.disabled = Boolean(task)
  const stop = $('#btn-stop')
  if (stop) stop.hidden = !task
  if (!task) setStatus('')
  else if (task.statusText) setStatus(task.statusText)
}

function setTaskStatus(task, text) {
  if (!task) return
  task.statusText = text
  if (isTaskCurrentView(task)) setStatus(text)
}

function finishTask(task) {
  if (!task) return
  if (activeTreeTasks.get(task.treeKey) === task) activeTreeTasks.delete(task.treeKey)
  if (S.doc && task.treeKey === currentTreeKey()) syncTaskButtons()
}

// Cache rendered surfaces only. Always read the current tree, highlights and metadata.
const recentViews = new Map()
const pixelBudget = 16 * 1024 * 1024
let viewerWorker
let originalDoc
let originalRevision
function disposeView(entry) {
  entry.parked?.root?.remove()
  entry.io?.disconnect()
  for (const c of entry.fragment?.querySelectorAll("canvas") || []) c.width = 0
  entry.pdf?.destroy().catch(() => {})
}
function retireViewer(keep = true) {
  const pages = $('#pages')
  const doc = S.doc
  const entry = { pdf: S.pdf, io: S.pdfIO, base: S.baseScale, zoom: S.zoom,
    width: $('#page-scroll').clientWidth, dpr: devicePixelRatio, pixels: 0 }
  entry.io?.disconnect()
  S.pdfIO = null
  const incomplete = buildingPdf === entry.pdf
  if (incomplete) buildingPdf = false
  if (!keep || !doc || !pages.firstChild || (entry.pdf && !entry.io)) return disposeView(entry)
  if (doc.kind === 'pdf') {
    if (!entry.pdf || !entry.io || incomplete || relayoutBusy || rotationNow() ||
        pages.childElementCount !== entry.pdf.numPages) return disposeView(entry)
    const bounds = $('#page-scroll').getBoundingClientRect()
    for (const c of pages.querySelectorAll('canvas')) {
      if (!c.width) continue
      const rect = c.getBoundingClientRect()
      if (renderTasks.has(c) || c.parentElement.dataset.drawn !== '1') {
        if (rect.bottom > bounds.top && rect.top < bounds.bottom) return disposeView(entry)
        renderTasks.get(c)?.cancel()
        c.parentElement.dataset.drawn = '0'
        c.width = c.height = 0
        continue
      }
      if (rect.bottom < bounds.top - 900 || rect.top > bounds.bottom + 900) {
        c.width = c.height = 0
        c.parentElement.dataset.drawn = '0'
        pageResources.get(c)?.cleanup()
        continue
      }
      entry.pixels += c.width * c.height
    }
  } else if (doc.kind === 'docx' || doc.kind === 'text' || doc.kind === 'image') {
    entry.text = doc.pages?.[0]?.text
    if (doc.kind === 'image') {
      const img = pages.querySelector('img')
      if (!img?.naturalWidth) return
      entry.pixels = img.naturalWidth * img.naturalHeight
    }
  } else return
  if (entry.pixels > pixelBudget || pages.childElementCount > 1500 || pages.getElementsByTagName('*').length > 20000) return disposeView(entry)
  entry.fragment = document.createDocumentFragment()
  while (pages.firstChild) entry.fragment.appendChild(pages.firstChild)
  entry.highlights = JSON.stringify(S.highlights)
  if (originalDoc?.id === doc.id && originalRevision && doc.pages.length <= 1500 &&
      doc.pages.reduce((sum, p) => sum + (p.text?.length || 0), 0) <= 3000000) {
    entry.snapshot = originalDoc
    entry.revision = originalRevision
  }
  entry.hash = doc.hash
  entry.kind = doc.kind
  entry.parked = parkTree()
  recentViews.set(doc.id, entry)
}
function restoreSurface(doc, seq, viewerWidth) {
  const entry = recentViews.get(doc.id)
  recentViews.delete(doc.id)
  let pixels = 0
  let count = 0
  for (const [key, item] of [...recentViews].reverse()) {
    pixels += item.pixels
    count++
    if (pixels > pixelBudget || count > 3) {
      recentViews.delete(key)
      disposeView(item)
    }
  }
  if (!entry) return false
  if (entry.kind !== doc.kind || entry.hash !== doc.hash || entry.zoom !== S.zoom ||
      (entry.pdf ? entry.width !== viewerWidth || entry.dpr !== devicePixelRatio ||
        !entry.fragment.querySelector('.page[data-page="'+(S.views[doc.id]?.page || 1)+'"][data-drawn="1"]')
        : entry.text !== doc.pages?.[0]?.text)) {
    disposeView(entry)
    return false
  }
  if (entry.pdf) {
    S.pdf = entry.pdf
    S.pdfIO = entry.io
    S.baseScale = entry.base
    pdfOwner = {docId: doc.id, seq, pdf: S.pdf}
    for (const el of entry.fragment.children) {
      if (el.dataset.drawn === '1') el.dataset.openSeq = String(seq)
      else entry.io.observe(el)
    }
  }
  $('#pages').append(entry.fragment)
  if (entry.pdf) {
    if (entry.highlights !== JSON.stringify(S.highlights)) renderHighlights()
    scheduleHeal(150)
  }
  return true
}

// Local timings only. No filenames, document IDs or content.
const switchTimes = []
window.addEventListener('keydown', e => {
  if (!e.altKey || !e.shiftKey || e.code !== 'KeyD' || e.repeat) return
  e.preventDefault()
  const latest = switchTimes.slice(-5).reverse().join('\n\n')
  window.alert('DocTree · 切换诊断 D12（毫秒，最近记录在前）\n\n' + (latest || '尚无记录'))
})

async function openDoc(id) {
  const start = performance.now()
  const seq = ++docOpenSeq
  if (S.doc) {
    const prevId = S.doc.id
    if (!buildingPdf && !viewRestoring) saveViewState(prevId)
    // 切走前先把上一份文档待保存的高亮提交掉，快照在编辑时就已冻结。
    await flushHighlightSave(prevId)
  }
  if (seq !== docOpenSeq) return
  const saved = performance.now()
  clearTimeout(viewSaveTimer)
  if (!recentViews.has(id)) beginDocSwitch()
  viewRestoring = true
  const cached = recentViews.get(id)
  if (!cached) setStatus('加载中…')
  // Parse the PDF concurrently with loading the document metadata and question tree.
  const pendingPdf = !cached && S.doc?.id !== id && S.docs.find(d=>d.id===id)?.kind === 'pdf'
    ? loadPdf(id,seq).catch(error=>({error})) : null
  const headers = window.DT_LOCAL ? {} : {'x-doctree-revision': cached?.revision || 'initial'}
  const r = await apiFetch(`/api/doc/${id}`, { headers }).then(x => x.json()).catch(e => ({error: e.message}))
  if (pendingPdf && (seq !== docOpenSeq || r.doc?.kind !== 'pdf' || r.error)) {
    pendingPdf.then(pdf => pdf?.destroy?.()).catch(()=>{})
  }
  if (r.unchanged && cached?.snapshot && cached.revision === r.revision) r.doc = cached.snapshot
  if (seq !== docOpenSeq) return // 用户又点了别的文档，这次结果作废
  if (r.error || !r.doc) {
    viewRestoring = false
    endDocSwitch()
    toast(r.error)
    setStatus('')
    return
  }
  const loaded = performance.now()
  const savedView = S.views[id] || null
  const viewerWidth = $('#page-scroll').clientWidth
  retireViewer()
  pdfOwner = null
  S.pdf = null
  originalRevision = r.revision
  originalDoc = r.revision ? r.doc : null
  // Page text is read-only. Keep mutable metadata separate from the cached response.
  if (originalDoc) {
    const {pages, ...meta} = originalDoc
    S.doc = {...structuredClone(meta), pages}
  } else S.doc = r.doc
  S.tree = r.tree || { nodes: {} }
  S.highlights = Array.isArray(S.doc.highlights) ? S.doc.highlights : []
  S.rotation = 0
  S.hlMode = false
  S.eraser = false
  S.pendingAnchor = null
  S.pendingParent = null
  S.collapsed = new Set(savedView?.collapsed || [])
  localStorage.setItem('dt:last', id)
  $('#doc-title').textContent = S.doc.title
  renderDocMeta()
  $('#hint').hidden = true
  if (cached && !S.selecting && !S.groupTarget && !S.mergeFrom) {
    for (const row of document.querySelectorAll('#doc-list .doc-item[data-id]')) {
      row.classList.toggle('active', row.dataset.id === id)
    }
  } else renderLibrary()
  const layout = performance.now()
  renderTree({ preserve: false, focusId: savedView?.treeAnchor?.id, parked: recentViews.get(id)?.parked })
  const treeReady = performance.now()
  $('#pages').innerHTML = ''
  updateZoomLabel()
  const restored = restoreSurface(S.doc, seq, viewerWidth)
  if (!restored) {
    beginDocSwitch()
    try {
      if (S.doc.kind === 'pdf') await renderPdf(seq, pendingPdf)
      else if (S.doc.kind === 'image') await renderImageDoc(seq)
      else renderTextDoc()
    } catch (err) {
      if (seq !== docOpenSeq) return
      toast(err.message)
    }
  }
  if (seq !== docOpenSeq) return
  syncTaskButtons()
  updateToolbar(false)
  if (restored || ['pdf', 'docx', 'text'].includes(S.doc.kind)) {
    const sc = $('#page-scroll')
    sc.scrollTop = savedView?.scrollTop || 0
    const tree = $('#tree')
    restoreTree(tree, savedView?.treeAnchor, savedView?.treeTop || 0)
    tree.scrollLeft = savedView?.treeLeft || 0
    viewRestoring = false
    endDocSwitch()
    updatePageNav()
  } else if (savedView) restoreViewState(id, savedView, () => { if (seq === docOpenSeq) endDocSwitch() })
  else requestAnimationFrame(() => { if (seq === docOpenSeq) { viewRestoring = false; endDocSwitch() } })
  const ready = performance.now()
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (seq !== docOpenSeq) return
    const frame = performance.now()
    const stages = [start,saved,loaded,layout,treeReady,ready,frame]
    const parts = ['保存','接口','列表','追问树','正文','等帧'].map((label,i) =>
      label + ' ' + Math.round(stages[i+1]-stages[i]))
    switchTimes.push(S.doc.kind + ' · ' + (restored ? '复用' : '重建') + ' · ' +
      Object.keys(S.tree.nodes || {}).length + ' 条追问 · 总计 ' + Math.round(frame-start) +
      '\n' + parts.join(' / '))
    if (switchTimes.length > 5) switchTimes.shift()
  }))
}

function beginDocSwitch() {
  const sc = $('#page-scroll')
  const load = $('#view-loading')
  sc?.classList.add('is-switching')
  $('#tree')?.classList.add('is-switching')
  if (load) load.hidden = false
}

function endDocSwitch() {
  const sc = $('#page-scroll')
  const load = $('#view-loading')
  sc?.classList.remove('is-switching')
  $('#tree')?.classList.remove('is-switching')
  if (load) load.hidden = true
}

function saveViewState(docId = S.doc?.id) {
  if (!docId) return
  const sc = $('#page-scroll')
  const tree = $('#tree')
  const v = { treeAnchor: treeAnchor(tree), scrollTop: sc ? sc.scrollTop : 0, treeTop: tree ? tree.scrollTop : 0, treeLeft: tree ? tree.scrollLeft : 0, collapsed: [...S.collapsed], at: Date.now() }
  if (S.doc && S.doc.id === docId && S.doc.kind === 'pdf' && sc) {
    v.page = currentPage()
    const el = document.querySelector(`.page[data-page="${v.page}"]`)
    if (el) {
      const top = el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop
      v.pageOffset = sc.scrollTop - top
    }
  }
  S.views[docId] = v
  try {
    localStorage.setItem('dt:views', JSON.stringify(S.views))
  } catch {}
}

let viewRestoring = false

function restoreViewState(docId, view, onDone) {
  const seq = docOpenSeq
  const v = view || S.views[docId]
  if (!v) {
    viewRestoring = false
    onDone?.()
    return
  }
  viewRestoring = true
  const apply = () => {
    if (seq !== docOpenSeq || !S.doc || S.doc.id !== docId) return
    const sc = $('#page-scroll')
    const tree = $('#tree')
    if (sc) {
      if (typeof v.scrollTop === 'number') {
        sc.scrollTop = v.scrollTop
      } else if (S.doc.kind === 'pdf' && v.page) {
        const el = document.querySelector(`.page[data-page="${v.page}"]`)
        if (el) {
          const top = el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop
          sc.scrollTop = Math.max(0, top + (v.pageOffset || 0))
        }
      }
      updatePageNav()
    }
    if (tree) {
      if (typeof v.treeTop === 'number') restoreTree(tree,v.treeAnchor,v.treeTop)
      if (typeof v.treeLeft === 'number') tree.scrollLeft = v.treeLeft
    }
  }
  let revealed = false
  const reveal = () => {
    if (revealed) return
    revealed = true
    onDone?.()
  }
  requestAnimationFrame(() => requestAnimationFrame(() => {
    apply()
    reveal()
  }))
  setTimeout(apply, 260)
  setTimeout(apply, 650)
  setTimeout(() => {
    if (seq !== docOpenSeq || !S.doc || S.doc.id !== docId) return
    viewRestoring = false
    saveViewState(docId)
  }, 1100)
}

let viewSaveTimer = 0
function scheduleViewSave() {
  if (viewRestoring) return
  clearTimeout(viewSaveTimer)
  viewSaveTimer = setTimeout(() => saveViewState(), 160)
}
window.addEventListener('beforeunload', () => saveViewState())
$('#page-scroll')?.addEventListener('scroll', scheduleViewSave, { passive: true })
$('#sidebar')?.addEventListener('scroll', e => { if (e.target.id === 'tree') scheduleViewSave() }, {capture:true, passive:true})


/* ================= PDF 渲染 ================= */
async function preparePdf() {
  S.pdfjs ??= await import(VENDOR + 'pdf.min.mjs?v=4.10.38')
  S.pdfjs.GlobalWorkerOptions.workerSrc = VENDOR + 'pdf.worker.wrapper.mjs?v=4.10.38'
  if (!viewerWorker || viewerWorker.destroyed) viewerWorker = new S.pdfjs.PDFWorker()
}

async function loadPdf(docId, seq) {
  await preparePdf()
  const src = window.DT_LOCAL ? await window.DTLocal.fileUrl(docId) : `/api/file/${docId}`
  if (seq !== docOpenSeq) return
  return S.pdfjs.getDocument({
    worker: viewerWorker,
    url: src,
    cMapUrl: VENDOR + 'cmaps/',
    cMapPacked: true
  }).promise
}

async function renderPdf(seq, pendingPdf) {
  const docId = S.doc.id
  const pdf = await (pendingPdf || loadPdf(docId,seq))
  if (pdf?.error) throw pdf.error
  if (!pdf) return
  if (seq !== docOpenSeq) {
    try {
      await pdf.destroy()
    } catch {}
    return
  }
  S.pdf = pdf
  pdfOwner = { docId, seq, pdf }

  const width = S.doc.pages?.[0]?.w || (await pdf.getPage(1)).getViewport({scale:1}).width
  if (seq !== docOpenSeq) return
  const avail = $('#page-scroll').clientWidth - 64
  S.baseScale = Math.max(0.35, Math.min(2.4, avail / width))

  const pages = $('#pages')
  const scroller = $('#page-scroll')
  const nearView = (el, pad = 900) => {
    const root = scroller.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    return r.bottom > root.top - pad && r.top < root.bottom + pad
  }
  const drawOne = async (el) => {
    if (S.pdf !== pdf || !el.isConnected) return
    try {
      await drawPage(+el.dataset.page, el)
    } catch (e) {
      console.warn('[draw]', el.dataset.page, e && e.message)
      el.dataset.drawn = '0'
      // 失败了重新挂回观察区，稍后再试，避免永久空白
      setTimeout(() => {
        try {
          if (S.pdf !== pdf || !el.isConnected) return
          io.observe(el)
        } catch {}
        scheduleHeal(300)
      }, 300)
    }
  }
  const io = new IntersectionObserver(
    (entries) => {
      if (S.pdf !== pdf) return
      for (const e of entries) {
        if (!e.isIntersecting || !nearView(e.target)) continue
        io.unobserve(e.target)
        drawOne(e.target)
      }
    },
    { root: scroller, rootMargin: '900px 0px' }
  )
  S.pdfIO = io

  const fragment = document.createDocumentFragment()
  buildingPdf = pdf
  try {
    // Older imports may lack dimensions. Limit concurrent page requests.
    let batchEnd = 0
    let missing = new Map()
    for (let n = 1; n <= pdf.numPages; n++) {
      if (seq !== docOpenSeq) return // 已经切到别的文档，别再往 #pages 里塞页
      const meta = S.doc.pages?.[n - 1]
      let v
      if (meta?.w && meta?.h) {
        const d = pageDims(meta)
        v = { width: d.w, height: d.h }
      } else {
        if (n > batchEnd) {
          batchEnd = Math.min(n + 7, pdf.numPages)
          const requests = []
          for (let i = n; i <= batchEnd; i++) {
            const size = S.doc.pages?.[i-1]
            if (!size?.w || !size?.h) requests.push(pdf.getPage(i).then(page => [i,page]))
          }
          missing = new Map(await Promise.all(requests))
        }
        if (seq !== docOpenSeq) return
        const page = missing.get(n)
        v = page.getViewport({ scale: pageScale(), rotation: (page.rotate + rotationNow()) % 360 })
      }
      const el = document.createElement('div')
      el.className = 'page'
      el.dataset.page = n
      el.dataset.docId = S.doc.id
      el.dataset.openSeq = String(seq)
      el.style.width = Math.floor(v.width) + 'px'
      el.style.height = Math.floor(v.height) + 'px'

      fragment.appendChild(el)
    }
    pages.append(fragment)
    scroller.scrollTop = S.views[docId]?.scrollTop || 0
    const target = pages.children[currentPage() - 1] || pages.firstElementChild
    const visible = [target]
    for (const direction of ['previousElementSibling', 'nextElementSibling']) {
      let el = target[direction]
      while (el && nearView(el, 0)) {
        visible.push(el)
        el = el[direction]
      }
    }
    await Promise.all(visible.map(drawOne))
    if (seq !== docOpenSeq) return
    for (const el of pages.children) if (el.dataset.drawn !== '1') io.observe(el)
  } finally {
    if (buildingPdf === pdf) buildingPdf = false
    if (S.pdf === pdf && relayoutAgain) {
      relayoutAgain = false
      relayoutPages()
    }
  }
  renderHighlights()
}

async function drawPage(n, el, page) {
  const owner = S.pdf
  page ??= await owner.getPage(n)
  if (S.pdf !== owner || !el.isConnected || el.dataset.docId !== S.doc?.id) return
  if (!el.querySelector('canvas')) {
    const canvas = document.createElement('canvas')
    const layer = document.createElement('div')
    layer.className = 'textLayer'
    el.append(canvas, layer)
  }
  const canvas = el.querySelector('canvas')
  pageResources.set(canvas, page)
  el.dataset.openSeq = String(pdfOwner?.seq)
  el.dataset.drawn = '0'

  // 同一块 canvas 上有未完成的渲染时，先取消并等它结束，避免并发报错
  const prev = renderTasks.get(canvas)
  if (prev) {
    try {
      prev.cancel()
    } catch {}
    try {
      await prev.promise
    } catch {}
  }

  if (owner !== S.pdf || !el.isConnected) return
  const viewport = page.getViewport({ scale: pageScale(), rotation: (page.rotate + rotationNow()) % 360 })
  // 依据真实缩放与屏幕像素比渲染，避免放大后发虚
  // 缩小查看时文字很小，保留完整屏幕像素比；放大到 120% 以上再限制，兼顾清晰度和内存
  const dpr = Math.min(window.devicePixelRatio || 1, S.zoom > 1.2 ? 1.5 : 2)
  canvas.width = Math.max(1, Math.floor(viewport.width * dpr))
  canvas.height = Math.max(1, Math.floor(viewport.height * dpr))
  canvas.style.width = Math.floor(viewport.width) + 'px'
  canvas.style.height = Math.floor(viewport.height) + 'px'
  const params = { canvasContext: canvas.getContext('2d'), viewport }
  if (dpr !== 1) params.transform = [dpr, 0, 0, dpr, 0, 0]

  const text = page.getTextContent().catch(() => null)
  const task = page.render(params)
  renderTasks.set(canvas, task)
  try {
    await task.promise
  } catch (e) {
    if (e && (e.name === 'RenderingCancelledException' || /cancel/i.test(String(e.message)))) return
    throw e
  } finally {
    if (renderTasks.get(canvas) === task) renderTasks.delete(canvas)
  }
  const content = await text
  if (owner !== S.pdf || !el.isConnected || renderTasks.has(canvas)) return
  await buildTextLayer(page, viewport, el.querySelector('.textLayer'), content)
  el.dataset.drawn = '1'
}

async function buildTextLayer(page, viewport, layer, content) {
  layer.innerHTML = ''
  layer.style.width = viewport.width + 'px'
  layer.style.height = viewport.height + 'px'
  const tc = content || await page.getTextContent()
  const frag = document.createDocumentFragment()
  const spans = []
  let prevEnd = null
  let prevY = null
  let prevStr = ''

  for (const it of tc.items) {
    if (!it.str) continue
    const tx = S.pdfjs.Util.transform(viewport.transform, it.transform)
    const fh = Math.hypot(tx[2], tx[3])
    if (!fh) continue
    const angle = Math.atan2(tx[1], tx[0])

    let text = it.str
    if (
      Math.abs(angle) < 0.001 &&
      prevEnd !== null &&
      Math.abs(tx[5] - prevY) < fh * 0.5 &&
      tx[4] - prevEnd > fh * 0.18 &&
      !/\s$/.test(prevStr) &&
      !/^\s/.test(text)
    ) {
      text = ' ' + text
    }

    const span = document.createElement('span')
    span.textContent = text
    span.style.left = tx[4].toFixed(2) + 'px'
    span.style.top = (tx[5] - fh).toFixed(2) + 'px'
    span.style.fontSize = fh.toFixed(2) + 'px'
    span.dataset.w = (it.width * viewport.scale).toFixed(2)
    span.dataset.angle = angle.toFixed(4)
    frag.appendChild(span)
    spans.push(span)

    prevEnd = tx[4] + it.width * viewport.scale
    prevY = tx[5]
    prevStr = it.str
  }
  layer.appendChild(frag)

  const widths = spans.map(s => s.getBoundingClientRect().width)
  let index = 0
  for (const s of spans) {
    const want = parseFloat(s.dataset.w)
    const got = widths[index++]
    const angle = parseFloat(s.dataset.angle) || 0
    const parts = []
    if (Math.abs(angle) > 0.001) parts.push(`rotate(${angle}rad)`)
    if (want > 0 && got > 0 && Math.abs(want - got) > 0.6) parts.push(`scaleX(${(want / got).toFixed(3)})`)
    if (parts.length) s.style.transform = parts.join(' ')
  }
}

/* ================= 休眠/切后台后画布白屏自愈 ================= */
function canvasBlank(canvas) {
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    const x = Math.floor(canvas.width / 2)
    const y = Math.floor(canvas.height / 2)
    const d = ctx.getImageData(x, y, 1, 1).data
    return d[3] === 0
  } catch {
    // 读不出来通常意味着画布已被回收，按“需要重画”处理
    return true
  }
}

let healTimer = 0
let healing = false

function releaseFarCanvases() {
  if (!S.doc || S.doc.kind !== 'pdf' || !S.pdf || buildingPdf) return
  const sc = $('#page-scroll')
  if (!sc) return
  const root = sc.getBoundingClientRect()
  const keep = 2400
  for (const el of document.querySelectorAll('.page')) {
    const c = el.querySelector('canvas')
    if (!c || !c.width) continue
    const r = el.getBoundingClientRect()
    if (r.bottom < root.top - keep || r.top > root.bottom + keep) {
      if (renderTasks.has(c) || el.dataset.drawn !== '1') continue
      // Keep the text layer for search and selections, release only offscreen drawing data.
      pageResources.get(c)?.cleanup()
      c.width = 0
      c.height = 0
      el.dataset.drawn = '0'
      try {
        S.pdfIO?.observe(el)
      } catch {}
    }
  }
}

let releaseTimer = 0
function scheduleRelease(delay = 500) {
  clearTimeout(releaseTimer)
  releaseTimer = setTimeout(releaseFarCanvases, delay)
}

function scheduleHeal(delay = 350, force = false) {
  clearTimeout(healTimer)
  healTimer = setTimeout(() => healBlankPages(force), delay)
}

async function healBlankPages(force = false) {
  if (healing || buildingPdf || relayoutBusy) return
  if (!S.doc || S.doc.kind !== 'pdf' || !S.pdf) return
  const sc = $('#page-scroll')
  const root = sc.getBoundingClientRect()
  healing = true
  try {
    let n = 0
    let left = 0
    for (const el of document.querySelectorAll('.page')) {
      const canvas = el.querySelector('canvas')
      if (!canvas) continue
      const r = el.getBoundingClientRect()
      const visible = r.bottom > root.top - 600 && r.top < root.bottom + 600
      if (!visible) continue
      const undrawn = el.dataset.drawn !== '1'
      if (renderTasks.has(canvas)) continue
      if (force || undrawn || canvasBlank(canvas)) {
        if (n < 12) {
          n++
          try {
            await drawPage(+el.dataset.page, el)
          } catch (e) {
            console.warn('[heal]', el.dataset.page, e && e.message)
          }
        } else {
          left++
        }
      }
    }
    if (n) renderHighlights()
    if (left) scheduleHeal(300)
    else scheduleRelease(200)
  } finally {
    healing = false
  }
}


async function renderImageDoc(seq) {
  const src = window.DT_LOCAL ? await window.DTLocal.fileUrl(S.doc.id) : `/api/file/${S.doc.id}`
  if (seq !== docOpenSeq) return
  const page = document.createElement('div')
  page.className = 'page image-page'
  page.dataset.page = '1'
  const img = document.createElement('img')
  img.src = src
  img.alt = S.doc.title || '图片'
  img.draggable = false
  page.appendChild(img)
  $('#pages').appendChild(page)
}

function renderTextDoc() {
  const text = S.doc.pages?.[0]?.text || ''
  const sheet = document.createElement('div')
  sheet.className = 'sheet'
  sheet.id = 'sheet'
  sheet.style.zoom = S.zoom
  if (S.doc.kind === 'md' || S.doc.kind === 'pptx') {
    sheet.innerHTML = renderMarkdown(text)
    enhanceChemBlocks(sheet)
    enhancePlotBlocks(sheet)
  enhanceCodeBlocks(sheet)
  } else if (S.doc.kind === 'docx' && S.doc.pages[0]?.wordMath && window.katex) {
    for (const paragraph of text.split(/\n{2,}/)) {
      const p = document.createElement('p')
      p.style.whiteSpace = 'pre-wrap'
      let offset = 0
      for (const match of paragraph.matchAll(/\\\(([\s\S]*?)\\\)|\\\[([\s\S]*?)\\\]/g)) {
        p.append(paragraph.slice(offset, match.index))
        const span = document.createElement('span')
        try {
          span.style.cssText = match[2] !== undefined ? 'display:block;overflow-x:auto' : 'display:inline-block;max-width:100%'
          window.katex.render(match[1] ?? match[2], span, {
            displayMode: match[2] !== undefined, trust: false, maxSize: 20, maxExpand: 500
          })
        } catch { span.textContent = match[0] }
        p.append(span)
        offset = match.index + match[0].length
      }
      p.append(paragraph.slice(offset))
      sheet.append(p)
    }
  } else {
    sheet.innerHTML = text
      .split(/\n{2,}/)
      .map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`)
      .join('')
  }
  $('#pages').appendChild(sheet)
}

/* ================= 选区 → 锚点 ================= */
function onMouseUp(e) {
  if (S.shotMode) return
  const t = e.target
  if (
    t instanceof Element &&
    (t.closest('#float-menu') || t.closest('#toolbar') || t.closest('#search-bar') || t.closest('#composer'))
  ) {
    return
  }
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || !sel.toString().trim()) return hideFloat()

  const range = sel.getRangeAt(0)
  const startEl = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement
  if (!startEl) return
  if (startEl.closest('#tree')) return markAnswerSelection(range, startEl, sel)
  if (startEl.closest('#pages')) return markDocSelection(range, startEl, sel)
  hideFloat()
}

function markDocSelection(range, startEl, sel) {
  const pageEl = startEl.closest('.page')
  const quote = sel.toString().trim()
  let anchor

  if (pageEl) {
    const layer = pageEl.querySelector('.textLayer')
    if (!layer) return
    let cum = 0
    let start = -1
    let end = -1
    for (const sp of layer.querySelectorAll('span')) {
      const len = sp.textContent.length
      const hit = range.intersectsNode(sp)
      if (hit && start < 0) start = cum
      if (hit) end = cum + len
      cum += len
    }
    const pr = pageEl.getBoundingClientRect()
    const rects = Array.from(range.getClientRects()).map((r) => ({
      x: (r.left - pr.left) / pr.width,
      y: (r.top - pr.top) / pr.height,
      w: r.width / pr.width,
      h: r.height / pr.height
    }))
    anchor = { kind: 'doc', page: +pageEl.dataset.page, quote, charStart: start, charEnd: end, rects }
  } else {
    const sheet = startEl.closest('#sheet')
    let charStart = 0
    if (sheet) {
      const pre = range.cloneRange()
      pre.selectNodeContents(sheet)
      pre.setEnd(range.startContainer, range.startOffset)
      charStart = pre.toString().length
    }
    anchor = { kind: 'doc', page: 1, quote, charStart }
  }

  if (S.hlMode) {
    addHighlight(anchor)
    hideFloat()
    return
  }

  // 只弹浮层，不立刻挂锚点：和回答选区的规则保持一致（v151）。
  // 以前这里选中就写 S.pendingAnchor + updateChip，
  // 结果 chip 一直挂着，用户点哪都以为“已经用这段提问”了。
  showFloat(range, [
    {
      label: '用这段提问',
      primary: true,
      run: () => {
        S.pendingAnchor = anchor
        S.pendingParent = null
        updateChip()
      }
    }
  ])
}

function markAnswerSelection(range, startEl, sel) {
  const card = startEl.closest('.node')
  if (!card) return hideFloat()
  const parentNode = S.tree?.nodes?.[card.dataset.id]
  const anchor = {
    kind: 'answer',
    nodeId: card.dataset.id,
    quote: sel.toString().trim(),
    page: parentNode?.anchor?.page || currentPage()
  }
  const parentId = card.dataset.id
  showFloat(range, [
    {
      label: '追问这段',
      primary: true,
      run: () => {
        S.pendingAnchor = anchor
        S.pendingParent = parentId
        updateChip()
      }
    }
  ])
}

/* ================= 浮层 ================= */
function showFloat(range, buttons) {
  const menu = $('#float-menu')
  menu.innerHTML = ''
  for (const b of buttons) {
    const btn = document.createElement('button')
    btn.textContent = b.label
    if (b.primary) btn.className = 'primary'
    btn.addEventListener('mousedown', (e) => e.preventDefault())
    btn.addEventListener('click', () => {
      hideFloat()
      try { b.run?.() } catch {}
      // 不直接发送：只把引用挂到输入框，由你决定写不写问题、何时点「发送」
      setStatus('已选中，可写问题后发送；留空直接点「发送」也行')
    })
    menu.appendChild(btn)
  }
  const r = range.getBoundingClientRect()
  menu.hidden = false
  const w = menu.offsetWidth
  const h = menu.offsetHeight
  let left = Math.min(window.innerWidth - w - 8, Math.max(8, r.left + r.width / 2 - w / 2))
  let top = r.top - h - 8
  if (top < 8) top = r.bottom + 8
  menu.style.left = left + 'px'
  menu.style.top = top + 'px'
}

function hideFloat() {
  $('#float-menu').hidden = true
}


/* ================= 提问 ================= */
function setWebSearch(on) {
  S.webSearch = Boolean(on)
  const btn = $('#btn-web')
  if (btn) btn.classList.toggle('on', S.webSearch)
  setStatus(S.webSearch ? '联网已开启：Search API 按次计费（约 5 元/1000 次），可与本地文档同时用' : '')
  setTimeout(() => { if (S.webSearch) setStatus('') }, 1800)
}

function setInstrMode(on) {
  S.instrMode = Boolean(on)
  const btn = $('#btn-instr')
  if (btn) btn.classList.toggle('on', S.instrMode)
  const q = $('#q')
  if (q) {
    q.placeholder = S.instrMode
      ? '输入指令，例如：以后用英文回答 / 少用公式 / 只讲结论'
      : '选中文字后点「发送」提问，留空也行'
  }
}

async function sendInstruction(text) {
  if (!S.doc) return toast('先打开一份文档')
  setStatus('指令发送中…')
  try {
    const r = await apiFetch('/api/instruction', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ docId: S.doc.id, text })
    })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(j.error || '指令发送失败')
    $('#q').value = ''
    autoGrowComposer()
    setInstrMode(false)
    toast(j.count === 0 ? '已清除所有指令' : j.reply ? `指令已生效：${j.reply}` : '指令已生效')
    // 当前打开文档的指令数要立刻反映到标题下面，不用重新打开
    if (S.doc) {
      S.doc.instructions = j.count === 0 ? [] : [...(S.doc.instructions || []), text]
      renderDocMeta()
    }
    await loadState()
    renderLibrary()
  } catch (e) {
    toast(String(e.message || e))
  } finally {
    setStatus('')
  }
}

async function send(forced) {
  if (!S.doc) return toast('先打开一份文档')
  if (activeTreeTasks.has(currentTreeKey())) return
  if (S.instrMode) {
    const text = String(forced ?? $('#q').value).trim()
    if (!text) return toast('先输入一条指令')
    return sendInstruction(text)
  }
  let anchor = S.pendingAnchor
  if (!anchor && S.doc) {
    // 没选文字：锚定到当前正在看的那一页，而不是第 1 页
    anchor = { kind: 'doc', page: S.doc.kind === 'pdf' ? currentPage() : 1, quote: '', free: true }
    S.pendingAnchor = anchor
  }
  let q = (forced ?? $('#q').value).trim()
  if (!q) {
    if (S.pendingShot) {
      // 只贴了图、没打字：按“解释这张图”处理
      q = '请解释这张图里的内容'
    } else if (!anchor) {
      return toast('先选中文字，或输入一个问题')
    } else {
      q =
        anchor.kind === 'answer'
          ? '请把这段展开讲讲'
          : anchor.kind === 'image'
            ? '请解释框选的这部分内容'
            : '请讲解这段内容'
    }
  }

  const parentId = S.pendingParent || null
  const image = S.pendingShot || undefined
  const sourceDocId = S.doc.id
  const treeKey = currentTreeKey()
  const openSeq = docOpenSeq
  const ac = new AbortController()
  const task = {
    id: ++taskSeq,
    kind: 'ask',
    sourceDocId,
    treeKey,
    openSeq,
    nodeId: null,
    node: null,
    controller: ac,
    statusText: '思考中…'
  }
  activeTreeTasks.set(treeKey, task)
  syncTaskButtons()

  try {
    const res = await apiFetch('/api/ask', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ docId: sourceDocId, parentId, anchor, question: q, image, web: S.webSearch }),
      signal: ac.signal
    })
    if (!res.ok) {
      const j = await res.json().catch(() => ({}))
      throw new Error(j.error || `请求失败 ${res.status}`)
    }
    if (isTaskCurrentView(task)) {
      $('#q').value = ''
      autoGrowComposer()
      S.pendingAnchor = null
      S.pendingParent = null
      S.pendingShot = null
      updateChip()
    }
    await consumeStream(res, task)
  } catch (e) {
    if (e && e.name === 'AbortError') {
      if (isTaskCurrentView(task)) {
        setTaskStatus(task, '已停止')
        // 服务端要先把 stopped 标记落盘，晚一点再拉一次树；期间切走则作废。
        setTimeout(() => {
          if (isTaskCurrentView(task)) refreshCurrentTree({ docId: sourceDocId, seq: openSeq, treeKey })
        }, 700)
      }
    } else if (isTaskCurrentView(task)) {
      toast(e.message)
    }
  } finally {
    finishTask(task)
    // 发送完把焦点还给输入框：按钮被 disable 过，焦点已经掉到 body 上了
  }
}

async function refreshCurrentTree(expected = {}) {
  const docId = expected.docId || S.doc?.id
  if (!docId) return
  const seq = expected.seq ?? docOpenSeq
  const treeKey = expected.treeKey || treeKeyFor(docId)
  try {
    const d = await apiFetch('/api/doc/' + docId).then((r) => r.json())
    if (!d || !d.tree) return
    if (!S.doc || S.doc.id !== docId || docOpenSeq !== seq || currentTreeKey() !== treeKey) return
    S.tree = d.tree
    renderTree()
  } catch {}
}

async function resumeNode(id) {
  if (!S.doc || activeTreeTasks.has(currentTreeKey())) return
  const sourceDocId = S.doc.id
  const treeKey = currentTreeKey()
  const openSeq = docOpenSeq
  const ac = new AbortController()
  const task = {
    id: ++taskSeq,
    kind: 'resume',
    sourceDocId,
    treeKey,
    openSeq,
    nodeId: id,
    node: null,
    controller: ac,
    statusText: '继续生成…'
  }
  activeTreeTasks.set(treeKey, task)
  syncTaskButtons()
  try {
    const res = await apiFetch('/api/ask/resume', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ docId: sourceDocId, nodeId: id }),
      signal: ac.signal
    })
    if (!res.ok) {
      const j = await res.json().catch(() => ({}))
      throw new Error(j.error || `请求失败 ${res.status}`)
    }
    await consumeStream(res, task)
  } catch (e) {
    if (e && e.name === 'AbortError') {
      if (isTaskCurrentView(task)) setTaskStatus(task, '已停止')
    } else if (isTaskCurrentView(task)) {
      toast(e.message)
    }
  } finally {
    finishTask(task)
  }
}

async function consumeStream(res, task) {
  let node = task?.node || null
  const current = () => isTaskCurrentView(task)

  const handle = (ev) => {
    if (!task) return
    if (ev.type === 'meta') {
      node = ev.node
      task.node = node
      task.nodeId = node.id
      if (!current()) return
      const prev = S.tree.nodes[node.id]
      if (prev?._shortLoading) node._shortLoading = true
      const isNew = !prev
      S.tree.nodes[node.id] = node
      if (isNew) appendNodeEl(node)
      else refreshNodeEl(node)
      scrollTreeEnd()
    } else if (ev.type === 'reasoning' && node) {
      node.reasoning = (node.reasoning || '') + ev.text
      if (!current()) return
      const card = document.querySelector(`#tree .node[data-id="${node.id}"]`)
      if (card) {
        let th = card.querySelector('.think')
        if (!th) {
          th = document.createElement('details')
          th.className = 'think'
          th.innerHTML = '<summary></summary><pre></pre>'
          const ansEl = card.querySelector('.answer')
          ansEl.parentNode.insertBefore(th, ansEl)
        }
        th.querySelector('summary').textContent = `思考中… ${node.reasoning.length} 字`
        th.querySelector('pre').textContent = node.reasoning
      }
      setTaskStatus(task, `思考中… ${node.reasoning.length} 字`)
    } else if (ev.type === 'delta' && node) {
      node.answer = (node.answer || '') + ev.text
      if (!current()) return
      const el = document.querySelector(`#tree .node[data-id="${node.id}"] .answer`)
      if (el) el.textContent = node.answer
      setTaskStatus(task, '生成中…')
    } else if (ev.type === 'usage' && node) {
      node.usage = ev.usage
      if (!current()) return
      const card = document.querySelector(`#tree .node[data-id="${node.id}"]`)
      const el = card?.querySelector('.node-usage')
      if (el) {
        el.textContent = usageLine(node.usage)
        el.hidden = !el.textContent
      }
    } else if (ev.type === 'web') {
      setTaskStatus(task, '正在联网搜索…')
    } else if (ev.type === 'tool') {
      const args = ev.args || {}
      const label =
        ev.name === 'read_page'
          ? `正在读第 ${args.page} 页…`
          : ev.name === 'read_pages'
            ? `正在读第 ${args.from}–${args.to} 页…`
          : ev.name === 'search_docs'
            ? `正在检索「${args.query || ''}」…`
            : '正在查看文档…'
      setTaskStatus(task, label)
    } else if (ev.type === 'stopped') {
      setTaskStatus(task, '已停止')
    } else if (ev.type === 'error') {
      if (current()) toast(ev.message)
    } else if (ev.type === 'done' && ev.node) {
      const doneNode = ev.node
      task.node = doneNode
      if (current()) {
        // 流式期间节点被删掉时不能靠 done 事件复活；只更新仍存在的节点。
        if (S.tree.nodes[doneNode.id]) {
          S.tree.nodes[doneNode.id] = doneNode
          refreshNodeEl(doneNode)
          document.querySelector(`#tree .node[data-id="${doneNode.id}"]`)?.scrollIntoView({ block: 'nearest' })
        }
        setTaskStatus(task, '')
      } else if (S.doc && task.treeKey === currentTreeKey() && task.openSeq !== docOpenSeq) {
        // A → B → A：旧流的事件不能套在新打开的快照上，重新拉服务端最新树。
        refreshCurrentTree({ docId: S.doc.id, seq: docOpenSeq, treeKey: task.treeKey })
      }
      requestShort(doneNode.id, task.sourceDocId)
    }
  }

  await readSSE(res, handle)
}

function scrollTreeEnd() {
  const box = $('#tree')
  box.scrollTop = box.scrollHeight
}

/* ================= 页面截图（移动端问图用） ================= */
window.__dtPageImage = async (pageNo, docId) => {
  const targetId = docId || S.doc?.id
  if (!targetId) return null
  const n = Math.max(1, Number(pageNo) || 1)
  const startSeq = docOpenSeq
  const targetIsCurrent = S.doc?.id === targetId
  const ownCanvas = () => {
    if (S.doc?.id !== targetId || docOpenSeq !== startSeq) return null
    const pageEl = document.querySelector(`.page[data-page="${n}"]`)
    const canvas = pageEl?.querySelector('canvas')
    if (!canvas || canvas.width < 900 || pageEl.dataset.drawn !== '1') return null
    if (pageEl.dataset.docId !== targetId || pageEl.dataset.openSeq !== String(startSeq)) return null
    return canvas
  }
  try {
    // 当前视图的画布只有在文档 ID、页码和打开序号全部吻合时才能复用。
    const canvas = ownCanvas()
    if (canvas) return canvas.toDataURL('image/png')

    const pdfjs = (S.pdfjs ??= await import(VENDOR + 'pdf.min.mjs?v=4.10.38'))
    pdfjs.GlobalWorkerOptions.workerSrc = VENDOR + 'pdf.worker.wrapper.mjs?v=4.10.38'
    // 只复用仍属于目标文档、且没有换过打开版本的 PDF 实例；否则从目标文档自己的文件加载。
    let pdf = null
    let loadedHere = false
    if (targetIsCurrent && docOpenSeq === startSeq && pdfOwner?.docId === targetId &&
        pdfOwner.seq === startSeq && pdfOwner.pdf === S.pdf) {
      pdf = S.pdf
    } else {
      const src = window.DT_LOCAL && window.DTLocal?.fileUrl ? await window.DTLocal.fileUrl(targetId) : `/api/file/${targetId}`
      pdf = await pdfjs.getDocument({ url: src, cMapUrl: VENDOR + 'cmaps/', cMapPacked: true }).promise
      loadedHere = true
    }
    try {
      const again = ownCanvas()
      if (again) return again.toDataURL('image/png')
      const page = await pdf.getPage(n)
      const vp = page.getViewport({
        scale: 1.3,
        rotation: (page.rotate + (targetIsCurrent && docOpenSeq === startSeq ? rotationNow() : 0)) % 360
      })
      const c = document.createElement('canvas')
      c.width = Math.ceil(vp.width)
      c.height = Math.ceil(vp.height)
      const ctx = c.getContext('2d')
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, c.width, c.height)
      await page.render({ canvasContext: ctx, viewport: vp }).promise
      return c.toDataURL('image/png')
    } finally {
      if (loadedHere) await pdf.destroy().catch(() => {})
    }
  } catch {
    return null
  }
}

/* ================= 截图 ================= */
function toggleShot(force) {
  if (!S.doc || S.doc.kind !== 'pdf') return toast('截图提问目前只支持 PDF')
  S.shotMode = force ?? !S.shotMode
  $('#btn-shot').classList.toggle('on', S.shotMode)
  $('#pages').classList.toggle('shot-mode', S.shotMode)
  if (S.shotMode) setStatus('拖拽框选区域，松手后带到输入框')
  else setStatus('')
}

let drag = null

function onShotDown(e) {
  if (!S.shotMode) return
  const page = e.target.closest('.page')
  if (!page || !page.querySelector('canvas')) return
  e.preventDefault()
  drag = { page, x0: e.clientX, y0: e.clientY, box: document.createElement('div') }
  drag.box.className = 'shot-box'
  page.appendChild(drag.box)
  const pr = page.getBoundingClientRect()
  drag.pr = pr
}

function onShotMove(e) {
  if (!drag) return
  const { pr, x0, y0, box } = drag
  const x = Math.min(x0, e.clientX) - pr.left
  const y = Math.min(y0, e.clientY) - pr.top
  const w = Math.abs(e.clientX - x0)
  const h = Math.abs(e.clientY - y0)
  Object.assign(box.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' })
}

function onShotUp(e) {
  if (!drag) return
  const { page, x0, y0, pr, box } = drag
  drag = null
  box.remove()
  const x = Math.min(x0, e.clientX) - pr.left
  const y = Math.min(y0, e.clientY) - pr.top
  const w = Math.abs(e.clientX - x0)
  const h = Math.abs(e.clientY - y0)
  if (w < 12 || h < 12) return

  const canvas = page.querySelector('canvas')
  const sx = canvas.width / pr.width
  const sy = canvas.height / pr.height
  const tmp = document.createElement('canvas')
  const rawW = Math.max(1, Math.round(w * sx))
  const rawH = Math.max(1, Math.round(h * sy))
  const k = Math.min(1, 1400 / rawW) // 控制体积与视觉 token 成本
  tmp.width = Math.max(1, Math.round(rawW * k))
  tmp.height = Math.max(1, Math.round(rawH * k))
  tmp.getContext('2d').drawImage(canvas, x * sx, y * sy, w * sx, h * sy, 0, 0, tmp.width, tmp.height)

  S.pendingShot = tmp.toDataURL('image/png')
  S.pendingAnchor = { kind: 'image', page: +page.dataset.page, quote: '（框选区域）' }
  S.pendingParent = null
  toggleShot(false)
  updateChip()
  // 不直接发送：图先挂到输入框，由你决定写不写问题、何时点「发送」
  setStatus('已截取，可写问题后发送；留空直接点「发送」也行')
}

/* ================= 杂项 UI ================= */





function clampZoom(z) {
  return Math.max(0.35, Math.min(3, z))
}

function updateZoomLabel(z = zoomPreviewZ ?? S.zoom) {
  $('#zoom-label').textContent = Math.round(z * 100) + '%'
}

/* ---------- 无极缩放 ---------- */
var zoomPreviewZ = null
var zoomPreviewTimer = 0

// 先把画面按目标比例预览（不动画布），停止操作后再按新比例重绘
function previewZoom(target) {
  if (!S.doc) return
  const z = clampZoom(target)
  zoomPreviewZ = z
  updateZoomLabel(z)
  if (S.doc.kind === 'pdf') {
    const pages = $('#pages')
    if (pages) pages.style.zoom = z / S.zoom
  } else {
    const sheet = $('#sheet')
    if (sheet) sheet.style.zoom = z
  }
  clearTimeout(zoomPreviewTimer)
  zoomPreviewTimer = setTimeout(commitZoom, 160)
}

function commitZoom() {
  if (zoomPreviewZ == null) return
  const z = zoomPreviewZ
  zoomPreviewZ = null
  const pages = $('#pages')
  if (pages) pages.style.zoom = ''
  setZoom(z)
}


/* ---------- 页面右键：讲解本页 ---------- */
function bindPageMenu() {
  const pages = $('#pages')
  const menu = $('#page-menu')
  if (!pages || !menu) return
  let pageNo = 0
  const hide = () => {
    menu.hidden = true
  }
  const showAt = (x, y) => {
    menu.hidden = false
    const w = menu.offsetWidth || 110
    const h = menu.offsetHeight || 32
    menu.style.left = Math.min(x, window.innerWidth - w - 8) + 'px'
    menu.style.top = Math.min(y, window.innerHeight - h - 8) + 'px'
  }

  pages.addEventListener('contextmenu', (e) => {
    if (!S.doc || S.doc.kind !== 'pdf') return
    const el = e.target.closest('.page')
    if (!el) return
    e.preventDefault()
    pageNo = Number(el.dataset.page || 0)
    showAt(e.clientX, e.clientY)
  })

  // 触屏长按
  let lp = 0
  pages.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length !== 1 || !S.doc || S.doc.kind !== 'pdf') return
      const el = e.target.closest('.page')
      if (!el) return
      const touch = e.touches[0]
      clearTimeout(lp)
      lp = setTimeout(() => {
        pageNo = Number(el.dataset.page || 0)
        showAt(touch.clientX, touch.clientY)
      }, 550)
    },
    { passive: true }
  )
  pages.addEventListener('touchmove', () => clearTimeout(lp), { passive: true })
  pages.addEventListener('touchend', () => clearTimeout(lp), { passive: true })

  $('#pm-explain')?.addEventListener('click', (e) => {
    e.stopPropagation()
    hide()
    if (!pageNo) return
    hideFloat()
    S.pendingParent = null
    S.pendingShot = null
    S.pendingAnchor = { kind: 'doc', page: pageNo, quote: '' }
    // 讲解整页时始终带上这一页的渲染图：文字层经常漏掉图片、公式和表格
    const cv = document.querySelector(`.page[data-page="${pageNo}"] canvas`)
    if (cv) {
      try {
        S.pendingShot = cv.toDataURL('image/jpeg', 0.9)
      } catch {}
    }
    send('讲解本页内容')
  })

  document.addEventListener('mousedown', (e) => {
    if (!menu.hidden && !menu.contains(e.target)) hide()
  })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hide()
  })
  $('#page-scroll')?.addEventListener('scroll', hide, { passive: true })
  window.addEventListener('resize', hide)
}

function bindWheelZoom() {
  const sc = $('#page-scroll')
  if (!sc) return
  sc.addEventListener(
    'wheel',
    (e) => {
      if (!(e.ctrlKey || e.metaKey)) return
      if (!S.doc || S.doc.kind !== 'pdf') return
      e.preventDefault()
      const factor = Math.exp(-e.deltaY * 0.0007)
      previewZoom((zoomPreviewZ ?? S.zoom) * factor)
    },
    { passive: false }
  )

  // 双指捏合
  let pinch = null
  const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY)
  sc.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length === 2 && S.doc?.kind === 'pdf') pinch = { d: dist(e.touches), z: zoomPreviewZ ?? S.zoom }
    },
    { passive: true }
  )
  sc.addEventListener(
    'touchmove',
    (e) => {
      if (!pinch || e.touches.length !== 2) return
      e.preventDefault()
      const k = dist(e.touches) / Math.max(1, pinch.d)
      previewZoom(pinch.z * k)
    },
    { passive: false }
  )
  sc.addEventListener('touchend', () => {
    pinch = null
  })
  sc.addEventListener('touchcancel', () => {
    pinch = null
  })
}

// 当前页：以视口顶部最近的页为准
function currentPage() {
  const sc = $('#page-scroll')
  const top = sc.getBoundingClientRect().top
  const pages = $('#pages').children
  if (pages.length < 2 || S.doc?.kind !== 'pdf') return 1
  // Page tops are ordered, including for PDFs with mixed paper sizes.
  let lo = 0, hi = pages.length - 1
  const distance = i => pages[i].getBoundingClientRect().top - top - 10
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (distance(mid) < 0) lo = mid + 1
    else hi = mid
  }
  return lo && Math.abs(distance(lo - 1)) <= Math.abs(distance(lo)) ? lo : lo + 1
}

function gotoPage(n) {
  if (!S.doc || S.doc.kind !== 'pdf') return
  const total = $('#pages').childElementCount
  const page = Math.min(total, Math.max(1, n))
  const el = document.querySelector(`.page[data-page="${page}"]`)
  if (!el) return
  const sc = $('#page-scroll')
  const top = el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop - 10
  sc.scrollTop = Math.max(0, top) // 直接切页，不做平滑滚动
  updatePageNav()
}

function turnPage(dir) {
  gotoPage(currentPage() + dir)
}

function setZoom(z) {
  S.zoom = clampZoom(z)
  localStorage.setItem('dt:zoom', S.zoom)
  updateZoomLabel()
  hideFloat()
  if (!S.doc) return
  if (S.doc.kind === 'pdf') relayoutPages()
  else {
    const sheet = $('#sheet')
    if (sheet) sheet.style.zoom = S.zoom
  }
}


function syncAnthropicNote() {
  const note = $('#anthropic-note')
  if (!note) return
  const fmt = $('#cfg-format')?.value
  const vfmt = $('#cfg-vision-format')?.value
  const base = ($('#cfg-base')?.value || '').toLowerCase()
  const vbase = ($('#cfg-vision-base')?.value || '').toLowerCase()
  const isAnthropic = fmt === 'anthropic' || vfmt === 'anthropic' || /anthropic\.com/.test(base) || /anthropic\.com/.test(vbase)
  note.hidden = !isAnthropic
}

function openSettings() {
  $('#cfg-base').value = S.cfg?.baseUrl || ''
  $('#cfg-model').value = S.cfg?.model || ''
  $('#cfg-kb-ocr').checked = S.cfg?.knowledgeOcr !== false
  $('#cfg-vision').value = S.cfg?.visionModel || ''
  $('#cfg-vision-base').value = S.cfg?.visionBaseUrl || ''
  $('#cfg-vision-key').value = ''
  $('#cfg-format').value = S.cfg?.apiFormat || 'auto'
  $('#cfg-vision-format').value = S.cfg?.visionFormat || 'auto'
  $('#cfg-key').value = ''
  const sver = $('#settings-ver')
  if (sver) sver.textContent = `当前版本 ${UI_VERSION} · ${APP_VERSION}`
  const upChk = $('#cfg-update-check')
  if (upChk) upChk.checked = localStorage.getItem('dt:verCheckOff') !== '1'
  syncAnthropicNote()
  $('#cfg-format')?.addEventListener('change', syncAnthropicNote)
  $('#cfg-vision-format')?.addEventListener('change', syncAnthropicNote)
  $('#cfg-base')?.addEventListener('input', syncAnthropicNote)
  const noAsk = $('#cfg-ask-remove')
  if (noAsk) noAsk.checked = localStorage.getItem(NO_ASK_REMOVE) !== '1'
  $('#settings').hidden = false
}

async function openUsage() {
  const m = $('#usage')
  if (!m) return
  m.hidden = false
  const body = $('#usage-body')
  body.innerHTML = '<p class="usage-empty">加载中…</p>'
  try {
    const data = await apiFetch('/api/usage').then((r) => r.json())
    const t = data.totals || {}
    const pct = Math.round((t.hitRate || 0) * 100)
    const fmt = (n) => formatTokens(n)
    const rows = (data.days || [])
      .slice()
      .reverse()
      .map(
        (d) => `<tr><td>${esc(d.date)}</td><td class="num">${fmt(d.total)}</td><td class="num">${fmt(d.cacheHit)}</td><td class="num">${d.requests}</td></tr>`
      )
      .join('')
    const docs = (data.docs || [])
      .map((d) => `<tr><td>${esc(d.title)}</td><td class="num">${fmt(d.total)}</td><td class="num">${d.requests}</td></tr>`)
      .join('')
    body.innerHTML = `
      <div class="usage-total">
        <div><b>${fmt(t.total)}</b><span>总 tokens</span></div>
        <div><b>${pct}%</b><span>缓存命中率</span></div>
        <div><b>${fmt(t.cacheHit)}</b><span>缓存命中</span></div>
        <div><b>${t.requests || 0}</b><span>提问数</span></div>
      </div>
      <div class="usage-sec">最近 14 天</div>
      <table class="usage-table"><thead><tr><th>日期</th><th class="num">tokens</th><th class="num">缓存命中</th><th class="num">提问</th></tr></thead><tbody>${rows || '<tr><td colspan="4" class="usage-empty">还没有记录</td></tr>'}</tbody></table>
      <div class="usage-sec">按文档</div>
      <table class="usage-table"><thead><tr><th>文档</th><th class="num">tokens</th><th class="num">提问</th></tr></thead><tbody>${docs || '<tr><td colspan="3" class="usage-empty">还没有记录</td></tr>'}</tbody></table>`
  } catch (e) {
    body.innerHTML = '<p class="usage-empty">加载失败：' + esc(String(e.message || e)) + '</p>'
  }
}

async function saveSettings() {
  const body = {
    baseUrl: $('#cfg-base').value.trim(),
    model: $('#cfg-model').value.trim(),
    knowledgeOcr: $('#cfg-kb-ocr').checked,
    visionModel: $('#cfg-vision').value.trim(),
    visionBaseUrl: $('#cfg-vision-base').value.trim(),
    apiFormat: $('#cfg-format').value,
    visionFormat: $('#cfg-vision-format').value,
    apiKey: $('#cfg-key').value.trim()
  }
  const vk = $('#cfg-vision-key').value.trim()
  if (vk) body.visionApiKey = vk
  await apiFetch('/api/config', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  })
  await loadState()
  $('#settings').hidden = true
  toast('设置已保存')
}

/* ================= 绑定 ================= */
/* ================= 工具条：页码 / 旋转 / 高亮 ================= */
function updateToolbar(refreshNav = true) {
  const pdf = Boolean(S.doc && S.doc.kind === 'pdf')
  $('#page-nav').hidden = !pdf
  $('#btn-rotate').hidden = !pdf
  $('#btn-hl').classList.toggle('on', S.hlMode)
  $('#btn-eraser').classList.toggle('on', S.eraser)
  $('#hl-colors').hidden = !S.hlMode
  $('#pages').classList.toggle('eraser', S.eraser)
  for (const d of document.querySelectorAll('#hl-colors .dot')) {
    d.style.background = d.dataset.color
    d.classList.toggle('sel', d.dataset.color === S.hlColor)
  }
  if (refreshNav) updatePageNav()
}

function updatePageNav() {
  if (!S.doc || S.doc.kind !== 'pdf') return
  const total = $('#pages').childElementCount
  const cur = currentPage()
  const inp = $('#page-input')
  if (document.activeElement !== inp) inp.value = cur
  $('#page-total').textContent = String(total)
  $('#btn-prev').disabled = cur <= 1
  $('#btn-next').disabled = cur >= total
}

let navTimer = 0
function onScrollerScroll() {
  clearTimeout(navTimer)
  navTimer = setTimeout(updatePageNav, 120)
}

function renderHighlights() {
  // 旋转视图下坐标会错位，先不画（避免高亮跑到别处）
  const hide = rotationNow() !== 0
  for (const el of document.querySelectorAll('.page')) {
    let layer = el.querySelector('.hl-layer')
    if (!layer && (hide || !S.highlights.some(h => h.page === +el.dataset.page))) continue
    if (!layer) {
      layer = document.createElement('div')
      layer.className = 'hl-layer'
      el.insertBefore(layer, el.firstChild)
    }
    layer.innerHTML = ''
    if (hide) continue
    const n = +el.dataset.page
    for (const h of S.highlights) {
      if (h.page !== n || !Array.isArray(h.rects)) continue
      for (const r of h.rects) {
        const d = document.createElement('div')
        d.className = 'hl'
        d.dataset.id = h.id
        d.style.setProperty('--c', h.color || '#ffe066')
        d.style.left = r.x * 100 + '%'
        d.style.top = r.y * 100 + '%'
        d.style.width = r.w * 100 + '%'
        d.style.height = r.h * 100 + '%'
        layer.appendChild(d)
      }
    }
  }
}

// 高亮保存：按文档分别防抖，并在编辑发生时冻结 docId + 深拷贝。
// 这样 A 的高亮不会因为 400ms 内切到 B 而被写成 B 的空列表；失败时保留 dirty 并自动重试。
const hlSaveState = new Map()

function hlSnapshot(list) {
  try {
    return structuredClone(list || [])
  } catch {
    return JSON.parse(JSON.stringify(list || []))
  }
}

function queueHighlightSave(docId, list) {
  if (!docId) return
  let st = hlSaveState.get(docId)
  if (!st) {
    st = { timer: 0, chain: Promise.resolve(), dirty: false, highlights: [], version: 0, retry: 0 }
    hlSaveState.set(docId, st)
  }
  clearTimeout(st.timer)
  st.highlights = hlSnapshot(list)
  st.dirty = true
  st.version++
  st.retry = 0
  st.timer = setTimeout(() => {
    st.timer = 0
    flushHighlightSave(docId)
  }, 400)
}

function flushHighlightSave(docId) {
  const st = hlSaveState.get(docId)
  if (!st) return Promise.resolve()
  if (st.timer) {
    clearTimeout(st.timer)
    st.timer = 0
  }
  if (!st.dirty) return st.chain
  // 同一文档的请求串行；旧响应不能覆盖后续修改。
  const run = st.chain
    .catch(() => {})
    .then(async () => {
      if (!st.dirty) return
      const snapshot = hlSnapshot(st.highlights)
      const version = st.version
      st.dirty = false
      try {
        const r = await apiFetch('/api/highlights', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ docId, highlights: snapshot })
        })
        if (!r.ok) throw new Error('高亮保存失败 ' + r.status)
        st.retry = 0
      } catch (e) {
        console.warn('[highlights] save failed:', e?.message || e)
        if (st.version === version) {
          st.dirty = true
          st.retry++
          if (st.retry <= 2) {
            clearTimeout(st.timer)
            st.timer = setTimeout(() => {
              st.timer = 0
              flushHighlightSave(docId)
            }, 800 * st.retry)
            toast('高亮保存失败，正在重试')
          } else {
            toast('高亮保存失败，请稍后再试')
          }
        }
      }
    })
  st.chain = run.catch(() => {})
  return st.chain
}

function saveHighlights() {
  if (!S.doc) return
  queueHighlightSave(S.doc.id, S.highlights)
}

function addHighlight(anchor) {
  if (!anchor || !Array.isArray(anchor.rects) || !anchor.rects.length) return
  const sig = `${anchor.page}|${anchor.rects
    .map((r) => [r.x, r.y, r.w, r.h].map((v) => Number(v).toFixed(3)).join(','))
    .join(';')}`
  if (S.highlights.some((h) => h.page === anchor.page && h.sig === sig)) return
  S.highlights.push({
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    page: anchor.page,
    rects: anchor.rects,
    color: S.hlColor,
    text: (anchor.quote || '').slice(0, 300),
    sig,
    createdAt: Date.now()
  })
  renderHighlights()
  saveHighlights()
}

async function rotateView() {
  if (!S.doc || S.doc.kind !== 'pdf') return
  S.rotation = (S.rotation + 90) % 360
  await relayoutPages()
  renderHighlights()
  updateToolbar()
}


/* ================= 追问树结构图 ================= */
const SVGNS = 'http://www.w3.org/2000/svg'
const tv = { x: 40, y: 30, k: 1, g: null }

function shortOf(n) {
  return String(n?.short || '').trim() || trunc(n?.question || '（无问题）', 18)
}

function updateTreeBlock(nodeId, text) {
  const el = document.querySelector(`.tv-node[data-nid="${nodeId}"] .tv-q`)
  if (el && text) el.textContent = text
}

// 让模型给这个节点起个短标题（单独一次调用，不进对话）；失败就静默。
// sourceDocId 必须来自发起任务的那份文档，不能读切换后的 S.doc。
async function requestShort(nodeId, sourceDocId) {
  const docId = sourceDocId || S.doc?.id
  if (!docId || !nodeId) return
  const treeKey = treeKeyFor(docId)
  const linked = S.doc && currentTreeKey() === treeKey ? S.tree.nodes?.[nodeId] : null
  // shortV 是标题版本：旧版本（更笼统的）要重新生成
  if (linked && linked.short && linked.shortV === 2) return
  const lockKey = `${treeKey}:${nodeId}`
  if (shortLoadingKeys.has(lockKey)) return
  shortLoadingKeys.add(lockKey)
  if (linked) linked._shortLoading = true
  try {
    const r = await apiFetch('/api/node/shorten', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ docId, nodeId })
    })
    if (r.ok) {
      const j = await r.json()
      if (j.short) {
        // 请求期间可能已经切到别的文档：只更新仍属于同一棵树且仍存在的节点。
        const node = S.doc && currentTreeKey() === treeKey ? S.tree.nodes?.[nodeId] : null
        if (node) {
          node.short = j.short
          node.shortV = 2
          updateTreeBlock(nodeId, j.short)
        }
      }
    }
  } catch {}
  shortLoadingKeys.delete(lockKey)
  const current = S.doc && currentTreeKey() === treeKey ? S.tree.nodes?.[nodeId] : null
  if (current) current._shortLoading = false
  else if (linked) linked._shortLoading = false
}

// 打开树视图时，给还没有小标题的节点补上（限并发 3，避免一次刷爆）
async function backfillShorts() {
  const missing = Object.values(S.tree.nodes || {})
    .filter((n) => !n.short || n.shortV !== 2)
    .map((n) => n.id)
    .slice(0, 60)
  let i = 0
  const worker = async () => {
    while (i < missing.length) {
      const id = missing[i++]
      await requestShort(id)
    }
  }
  await Promise.all([worker(), worker(), worker()])
}

function openTreeView() {
  if (!S.doc) return
  $('#treeview').hidden = false
  renderTreeGraph()
  backfillShorts()
}

function closeTreeView() {
  $('#treeview').hidden = true
}

function renderTreeGraph() {
  const svg = $('#tv-svg')
  svg.innerHTML = ''
  const nodes = Object.values(S.tree.nodes || {})
  if (!nodes.length) {
    const t = document.createElementNS(SVGNS, 'text')
    t.setAttribute('x', '40')
    t.setAttribute('y', '60')
    t.setAttribute('fill', '#7f8aa0')
    t.setAttribute('font-size', '14')
    t.textContent = '还没有追问'
    svg.appendChild(t)
    return
  }

  const NODE_W = 216
  const NODE_H = 62
  const GAP_X = 64
  const GAP_Y = 22

  const byParent = new Map()
  for (const n of nodes) {
    const key = n.parentId || 'root'
    if (!byParent.has(key)) byParent.set(key, [])
    byParent.get(key).push(n)
  }
  for (const arr of byParent.values()) arr.sort((a, b) => a.createdAt - b.createdAt)

  const pos = new Map()
  let cursor = 0
  let maxX = 0
  const walk = (id, depth) => {
    const kids = byParent.get(id) || []
    let y
    if (!kids.length) {
      y = cursor
      cursor += NODE_H + GAP_Y
    } else {
      const ys = kids.map((k) => walk(k.id, depth + 1))
      y = (ys[0] + ys[ys.length - 1]) / 2
    }
    pos.set(id, { x: depth * (NODE_W + GAP_X), y })
    maxX = Math.max(maxX, depth * (NODE_W + GAP_X) + NODE_W)
    return y
  }
  ;(byParent.get('root') || []).forEach((r) => walk(r.id, 0))

  const g = document.createElementNS(SVGNS, 'g')
  svg.appendChild(g)
  tv.g = g

  for (const n of nodes) {
    if (!n.parentId) continue
    const p = pos.get(n.parentId)
    const c = pos.get(n.id)
    if (!p || !c) continue
    const x1 = p.x + NODE_W
    const y1 = p.y + NODE_H / 2
    const x2 = c.x
    const y2 = c.y + NODE_H / 2
    const mx = (x1 + x2) / 2
    const path = document.createElementNS(SVGNS, 'path')
    path.setAttribute('d', `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`)
    path.setAttribute('fill', 'none')
    path.style.stroke = 'var(--line-2)'
    path.setAttribute('stroke-width', '1.6')
    g.appendChild(path)
  }

  for (const n of nodes) {
    const p = pos.get(n.id)
    if (!p) continue
    const grp = document.createElementNS(SVGNS, 'g')
    grp.setAttribute('transform', `translate(${p.x},${p.y})`)
    grp.style.cursor = 'pointer'

    const rect = document.createElementNS(SVGNS, 'rect')
    rect.setAttribute('width', NODE_W)
    rect.setAttribute('height', NODE_H)
    rect.setAttribute('rx', '10')
    rect.style.fill = 'var(--panel-3)'
    rect.style.stroke = n.anchor?.kind === 'answer' ? 'var(--accent-line)' : 'var(--line-2)'
    grp.appendChild(rect)

    const fo = document.createElementNS(SVGNS, 'foreignObject')
    fo.setAttribute('x', '0')
    fo.setAttribute('y', '0')
    fo.setAttribute('width', String(NODE_W))
    fo.setAttribute('height', String(NODE_H))
    const div = document.createElement('div')
    div.className = 'tv-node'
    div.dataset.nid = n.id
    div.title = n.question || ''
    div.innerHTML = `<div class="tv-q">${esc(shortOf(n))}</div>`
    fo.appendChild(div)
    grp.appendChild(fo)
    grp.addEventListener('click', (e) => {
      e.stopPropagation()
      jumpToNode(n.id)
    })
    g.appendChild(grp)
  }

  const box = svg.getBoundingClientRect()
  const contentW = maxX
  const contentH = Math.max(cursor, NODE_H)
  const k = Math.min(1.5, (box.width - 80) / Math.max(1, contentW), (box.height - 80) / Math.max(1, contentH))
  tv.k = Math.max(0.2, k)
  tv.x = Math.max(40, (box.width - contentW * tv.k) / 2)
  tv.y = Math.max(30, (box.height - contentH * tv.k) / 2)
  applyTv()
}

function applyTv() {
  if (tv.g) tv.g.setAttribute('transform', `translate(${tv.x},${tv.y}) scale(${tv.k})`)
}

function jumpToNode(id) {
  let cur = S.tree.nodes[id]
  while (cur) {
    S.collapsed.delete(cur.id)
    cur = cur.parentId ? S.tree.nodes[cur.parentId] : null
  }
  closeTreeView()
  // 不能用默认的 preserve：renderTree 会在下一帧把 scrollTop 还原回旧位置，
  // 把刚才的定位直接冲掉（v179 用户报「点块定位不回去」就是这个原因）。
  renderTree({ preserve: false, focusId: id })
  requestAnimationFrame(() => {
    const el = document.querySelector(`#tree .node[data-id="${id}"]`)
    if (!el) return
    // .node 包着整棵子树的 .children，比卡片大得多；直接对它 scrollIntoView
    // 会按"整棵子树"居中，卡片本身反而落到视口外。要定位的是这一条自己的卡片。
    const card = el.querySelector(':scope > .node-card') || el
    card.scrollIntoView({ block: 'center' })
    el.classList.add('tv-flash')
    clearTimeout(el._flashTimer)
    el._flashTimer = setTimeout(() => el.classList.remove('tv-flash'), 1300)
  })
}

function bindTreeView() {
  const canvas = $('#tv-canvas')
  if (!canvas) return
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault()
      const r = canvas.getBoundingClientRect()
      const mx = e.clientX - r.left
      const my = e.clientY - r.top
      const k2 = Math.min(2.5, Math.max(0.2, tv.k * Math.exp(-e.deltaY * 0.0012)))
      tv.x = mx - ((mx - tv.x) * k2) / tv.k
      tv.y = my - ((my - tv.y) * k2) / tv.k
      tv.k = k2
      applyTv()
    },
    { passive: false }
  )

  let drag = null
  canvas.addEventListener('mousedown', (e) => {
    if (e.target.closest('.tv-node')) return
    drag = { dx: e.clientX - tv.x, dy: e.clientY - tv.y }
    canvas.classList.add('dragging')
  })
  window.addEventListener('mousemove', (e) => {
    if (!drag) return
    tv.x = e.clientX - drag.dx
    tv.y = e.clientY - drag.dy
    applyTv()
  })
  window.addEventListener('mouseup', () => {
    drag = null
    canvas.classList.remove('dragging')
  })
}

function bind() {
  $('#file-input').addEventListener('change', (e) => {
    importFiles(Array.from(e.target.files || []))
    e.target.value = ''
  })

  window.addEventListener('dragover', (e) => e.preventDefault())
  window.addEventListener('drop', (e) => {
    e.preventDefault()
    const files = Array.from(e.dataTransfer?.files || [])
    if (!files.length) return
    // 拖到输入框上 = 给这次提问配图；拖到别处 = 导入成文档
    const inComposer = e.target instanceof Element && Boolean(e.target.closest('#composer'))
    const img = files.find((f) => /^image\//.test(f.type || ''))
    if (inComposer && img) {
      readImageForAsk(img)
        .then((url) => {
          S.pendingShot = url
          updateChip()
          toast('图片已附上，会和这次提问一起发送')
        })
        .catch((err) => toast('图片读取失败：' + (err.message || err)))
      return
    }
    importFiles(files)
  })

  $('#cfg-update-check')?.addEventListener('change', (e) => {
    if (e.target.checked) localStorage.removeItem('dt:verCheckOff')
    else localStorage.setItem('dt:verCheckOff', '1')
  })

  $('#cfg-ask-remove')?.addEventListener('change', (e) => {
    if (e.target.checked) localStorage.removeItem(NO_ASK_REMOVE)
    else localStorage.setItem(NO_ASK_REMOVE, '1')
  })

  $('#btn-send').addEventListener('click', () => send())
  $('#stale-x')?.addEventListener('click', () => { const el = $('#stale'); if (el) el.hidden = true })

  const locateBtn = $('#btn-locate')
  if (locateBtn) {
    locateBtn.addEventListener('click', () => {
      const items = document.querySelectorAll('#tree .node')
      const el = items[items.length - 1]
      if (!el) return
      el.scrollIntoView({ block: 'center', behavior: 'smooth' })
      el.classList.remove('flash')
      void el.offsetWidth
      el.classList.add('flash')
      setTimeout(() => el.classList.remove('flash'), 1100)
    })
  }

  $('#effort').addEventListener('input', () => {
    $('#effort-label').textContent = EFFORT_LABELS[Number($('#effort').value)]
    paintRange($('#effort'))
  })
  $('#effort').addEventListener('change', async () => {
    const i = Number($('#effort').value)
    S.cfg.effort = EFFORT_IDS[i]
    await apiFetch('/api/config', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ effort: S.cfg.effort })
    })
    toast(`思考强度：${EFFORT_LABELS[i]}`)
  })
  $('#q').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      send()
    }
  })
  $('#q').addEventListener('input', autoGrowComposer)
  setTimeout(autoGrowComposer, 0)

  document.addEventListener('mouseup', onMouseUp)
  document.addEventListener('mousedown', (e) => {
    if (!(e.target instanceof Element) || !e.target.closest('#float-menu')) hideFloat()
  })

  // iOS Safari：长按选中后不触发 mouseup，用 touchend 补一次浮层
  const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  if (isIOS) {
    document.addEventListener(
      'touchend',
      (e) => {
        const t = e.target
        if (
          t instanceof Element &&
          (t.closest('#float-menu') || t.closest('#toolbar') || t.closest('#composer') || t.closest('#search-bar'))
        ) {
          return
        }
        setTimeout(() => {
          const sel = window.getSelection()
          if (sel && !sel.isCollapsed && sel.toString().trim()) onMouseUp(e)
        }, 260)
      },
      { passive: true }
    )
  }

  const zoomHold = (btn, dir) => {
    if (!btn) return
    let hold = 0
    let rep = 0
    const bump = () => previewZoom((zoomPreviewZ ?? S.zoom) + dir * 0.01)
    const stop = () => {
      clearTimeout(hold)
      clearInterval(rep)
      rep = 0
    }
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault()
      bump()
      hold = setTimeout(() => {
        rep = setInterval(bump, 60)
      }, 320)
    })
    btn.addEventListener('pointerup', stop)
    btn.addEventListener('pointerleave', stop)
    btn.addEventListener('pointercancel', stop)
  }
  zoomHold($('#btn-zoom-in'), 1)
  zoomHold($('#btn-zoom-out'), -1)
  $('#zoom-label').addEventListener('dblclick', () => setZoom(1))
  bindWheelZoom()
  bindPageMenu()
  $('#btn-shot').addEventListener('click', () => toggleShot())
  $('#btn-instr')?.addEventListener('click', () => setInstrMode(!S.instrMode))
  $('#btn-web')?.addEventListener('click', () => setWebSearch(!S.webSearch))

  // 选图按钮：和粘贴图片走同一条路（挂到本次提问上，不发文档）
  const imageInput = $('#image-input')
  $('#btn-image')?.addEventListener('click', () => imageInput?.click())
  imageInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0]
    e.target.value = '' // 允许连续选同一张图
    if (!file) return
    try {
      S.pendingShot = await readImageForAsk(file)
      updateChip()
      toast('图片已附上，会和这次提问一起发送')
    } catch (err) {
      toast('图片读取失败：' + (err.message || err))
    }
  })

  document.addEventListener('paste', async (e) => {
    const items = [...(e.clipboardData?.items || [])].filter((i) => i.type.startsWith('image/'))
    if (!items.length) return
    e.preventDefault()
    const file = items.map((i) => i.getAsFile()).find(Boolean)
    if (!file) return
    // 剪贴板里的图片当作“本次提问的配图”，跟着问题一起发出去；
    // 想把它存成文档请走「导入」按钮或把文件拖到列表。
    try {
      S.pendingShot = await readImageForAsk(file)
      updateChip()
      toast(items.length > 1 ? '已附上第一张图片，会和这次提问一起发送' : '图片已附上，会和这次提问一起发送')
    } catch (err) {
      toast('图片读取失败：' + (err.message || err))
    }
  })
  $('#btn-stop')?.addEventListener('click', () => {
    if (S.abort) S.abort.abort()
  })
  $('#doc-meta')?.addEventListener('click', (e) => {
    if (e.target.closest('.meta-instr')) {
      e.stopPropagation()
      openInstrPop()
    } else if (e.target.closest('.meta-kb')) {
      e.stopPropagation()
      openKbPop()
    }
  })
  $('#instr-clear')?.addEventListener('click', clearInstructions)
  $('#kb-edit')?.addEventListener('click', () => {
    if (S.doc) {
      closeKbPop()
      startKbSelecting(S.doc.id)
    }
  })
  $('#kb-clear')?.addEventListener('click', clearKnowledge)
  document.addEventListener('mousedown', (e) => {
    const ip = $('#instr-pop')
    if (ip && !ip.hidden && !ip.contains(e.target) && !e.target.closest('.meta-instr')) closeInstrPop()
    const kp = $('#kb-pop')
    if (kp && !kp.hidden && !kp.contains(e.target) && !e.target.closest('.meta-kb')) closeKbPop()
  })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeInstrPop()
      closeKbPop()
    }
  })
  const comp = $('#composer')
  comp?.addEventListener('pointerdown', (e) => {
    if (!(e.target instanceof Element)) return
    if (e.target.closest('input, textarea, button, .chip-x')) return
    setTimeout(() => $('#q')?.focus(), 0)
  })
  $('#btn-group')?.addEventListener('click', () => (S.selecting ? cancelSelecting() : startSelecting()))
  $('#group-create')?.addEventListener('click', createGroupFromSelection)
  $('#group-cancel')?.addEventListener('click', cancelSelecting)

  // 工具条：页码 / 旋转 / 荧光笔 / 擦除
  $('#btn-prev').addEventListener('click', () => turnPage(-1))
  $('#btn-next').addEventListener('click', () => turnPage(1))
  $('#page-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      const n = parseInt($('#page-input').value, 10)
      if (n) gotoPage(n)
      $('#page-input').blur()
    }
  })
  $('#page-input').addEventListener('blur', updatePageNav)
  $('#btn-rotate').addEventListener('click', rotateView)
  $('#btn-search').addEventListener('click', openSearch)
  $('#btn-hl').addEventListener('click', () => {
    S.hlMode = !S.hlMode
    if (S.hlMode) S.eraser = false
    updateToolbar()
  })
  $('#btn-eraser').addEventListener('click', () => {
    S.eraser = !S.eraser
    if (S.eraser) S.hlMode = false
    updateToolbar()
  })
  $('#hl-colors').addEventListener('click', (e) => {
    const dot = e.target.closest('.dot')
    if (!dot) return
    S.hlColor = dot.dataset.color
    updateToolbar()
  })
  $('#page-scroll').addEventListener('scroll', onScrollerScroll, { passive: true })
  $('#page-scroll').addEventListener('scroll', () => {
    scheduleRelease(600)
    scheduleHeal(500)
  }, { passive: true })
  $('#page-scroll').addEventListener('scrollend', () => {
    scheduleRelease(150)
    scheduleHeal(120)
  }, { passive: true })
  $('#pages').addEventListener('pointerdown', () => {
    if (S.doc && S.doc.kind === 'pdf') scheduleHeal(0)
  })

  // 休眠 / 切后台后画布可能被系统回收成白板，回来时自动重绘
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') scheduleHeal(500, true)
  })
  window.addEventListener('focus', () => scheduleHeal(600, true))
  window.addEventListener('pageshow', () => scheduleHeal(700, true))
  document.addEventListener('resume', () => scheduleHeal(400, true))

  // 兜底巡检：休眠唤醒偶尔不触发任何事件，每 20 秒查一次可视区画布
  setInterval(() => {
    if (document.visibilityState === 'visible') healBlankPages()
  }, 20000)
  $('#pages').addEventListener('click', (e) => {
    if (!S.eraser) return
    const hl = e.target.closest('.hl')
    if (!hl) return
    e.preventDefault()
    e.stopPropagation()
    S.highlights = S.highlights.filter((h) => h.id !== hl.dataset.id)
    renderHighlights()
    saveHighlights()
    toast('已删除一条高亮')
  })

  // 搜索
  bindSearch()

  $('#pages').addEventListener('mousedown', onShotDown, true)
  window.addEventListener('mousemove', onShotMove)
  window.addEventListener('mouseup', onShotUp)

  $('#anchor-chip .chip-x').addEventListener('click', () => {
    S.pendingAnchor = null
    S.pendingParent = null
    updateChip()
  })
  $('#shot-chip .chip-x').addEventListener('click', () => {
    S.pendingShot = null
    S.pendingAnchor = null
    updateChip()
  })

  $('#btn-settings').addEventListener('click', openSettings)
  $('#btn-sidebar')?.addEventListener('click', () => setLeftCollapsed(!$('#app').classList.contains('collapsed')))
  $('#btn-collapse')?.addEventListener('click', () => setLeftCollapsed(true))
  $('#btn-expand')?.addEventListener('click', () => setLeftCollapsed(false))
  bindResizers()
  $('#cfg-cancel').addEventListener('click', () => ($('#settings').hidden = true))
  $('#cfg-save').addEventListener('click', saveSettings)
  $('#btn-usage')?.addEventListener('click', openUsage)
  $('#usage-close')?.addEventListener('click', () => ($('#usage').hidden = true))
  $('#usage')?.addEventListener('click', (e) => { if (e.target.id === 'usage') $('#usage').hidden = true })
  $('#settings').addEventListener('click', (e) => {
    if (e.target.id === 'settings') $('#settings').hidden = true
  })

  $('#btn-export').addEventListener('click', () => {
    if (!S.doc) return toast('先打开文档')
    if (window.DT_LOCAL) return window.DTLocal.downloadExport(S.doc.id)
    location.href = `/api/export/${S.doc.id}`
  })
  $('#btn-treeview').addEventListener('click', openTreeView)
  $('#tv-close').addEventListener('click', closeTreeView)
  $('#treeview').addEventListener('click', (e) => {
    if (e.target.id === 'treeview') closeTreeView()
  })
  bindTreeView()

  /*
   * 但「输入框空着」的时候，方向键没有任何编辑意义 —— 这时应该去翻页/滚动页面。
   * 规则：
   *   - 组合输入（isComposing / keyCode 229）一律不拦，交给输入法；
   *   - 弹窗里、别的输入框里不拦；
   *   - #q 里还有文字时也不拦（要移动光标/选字）；
   *   - 只有 #q 空着时，才把方向键让给 viewer。
   * 这里只 preventDefault，不碰焦点，所以不会重新引入丢焦点的问题。
   */
  function pageKeysAllowed(e) {
    if (e.isComposing || e.keyCode === 229) return false
    const t = e.target
    if (!(t instanceof Element)) return true
    if (t.closest('.modal')) return false
    const ctl = t.closest('input, textarea, [contenteditable="true"]')
    if (!ctl) return true
    if (ctl.id !== 'q') return false
    return !$('#q').value.trim()
  }

  document.addEventListener('keydown', (e) => {
    // Ctrl/Cmd +/- 缩放页面，Ctrl/Cmd 0 回到 100%
    if ((e.ctrlKey || e.metaKey) && !e.altKey && S.doc) {
      const k = e.key
      const cur = zoomPreviewZ ?? S.zoom
      if (k === '=' || k === '+') {
        e.preventDefault()
        previewZoom(cur * 1.12)
        return
      }
      if (k === '-' || k === '_') {
        e.preventDefault()
        previewZoom(cur / 1.12)
        return
      }
      if (k === '0') {
        e.preventDefault()
        previewZoom(1)
        return
      }
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault()
      openSearch()
      return
    }
    if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) {
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (!pageKeysAllowed(e)) return
      if (!S.doc || S.shotMode) return
      e.preventDefault()
      const sc = $('#page-scroll')
      if (e.key === 'Home') sc.scrollTop = 0
      else if (e.key === 'End') sc.scrollTop = sc.scrollHeight
      else if (e.key === 'PageUp') sc.scrollTop -= sc.clientHeight * 0.9
      else if (e.key === 'PageDown') sc.scrollTop += sc.clientHeight * 0.9
      else sc.scrollTop += (e.key === 'ArrowUp' ? -1 : 1) * 90
      updatePageNav()
      return
    }
    if (e.key === 'Escape' && !$('#search-bar').hidden) {
      closeSearch()
      return
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (!pageKeysAllowed(e)) return
      if (S.shotMode) return
      const sel = window.getSelection()
      if (sel && !sel.isCollapsed && sel.toString().trim()) return
      if (!S.doc || S.doc.kind !== 'pdf') return
      e.preventDefault()
      turnPage(e.key === 'ArrowRight' ? 1 : -1)
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
      e.preventDefault()
      setLeftCollapsed(!$('#app').classList.contains('collapsed'))
      return
    }
    if (e.key === 'Escape') {
      if (S.mergeFrom) {
        S.mergeFrom = null
        renderLibrary()
        return
      }
      hideFloat()
      $('#settings').hidden = true
      $('#treeview').hidden = true
      if (S.shotMode) toggleShot(false)
      if (S.hlMode || S.eraser) {
        S.hlMode = false
        S.eraser = false
        updateToolbar()
      }
    }
  })

  window.addEventListener('resize', () => {
    hideFloat()
    clearTimeout(resizeTimer)
    resizeTimer = setTimeout(() => {
      applySavedWidths(true)
      refitPdf()
    }, 160)
  })
}

