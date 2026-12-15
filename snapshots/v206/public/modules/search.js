/* 文档内搜索：高亮、跳转、逐页绘制矩形（从 app.js 抽出）
 * 依赖注入：gotoPage 由 app.js 在启动时通过 setSearchDeps 传入，避免和 viewer 循环引用。 */
import { $ } from './util.js'
import { S } from './state.js'

let deps = { gotoPage: () => {} }
export function setSearchDeps(next) {
  deps = { ...deps, ...next }
}

/* ================= 文档内搜索 ================= */
let searchTimer = 0
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export function openSearch() {
  if (!S.doc) return
  $('#search-bar').hidden = false
  $('#search-input').focus()
  $('#search-input').select()
}

export function closeSearch() {
  clearTimeout(searchTimer) // 防抖里还排着一次 runSearch，不清掉会在关掉后画出高亮并滚动页面
  $('#search-bar').hidden = true
  S.matches = []
  S.matchIdx = -1
  S.searchQ = ''
  $('#search-count').textContent = '0/0'
  document.querySelectorAll('.search-hit').forEach((x) => x.remove())
  sheetIndexCache = null
}

let sheetIndexCache = null

function buildSheetIndex(sheet) {
  const walker = document.createTreeWalker(sheet, NodeFilter.SHOW_TEXT)
  const nodes = []
  const starts = []
  let text = ''
  let n
  while ((n = walker.nextNode())) {
    nodes.push(n)
    starts.push(text.length)
    text += n.textContent
  }
  return { sheet, nodes, starts, text }
}

function getSheetIndex(force = false) {
  const sheet = $('#sheet')
  if (!sheet) return null
  if (force || !sheetIndexCache || sheetIndexCache.sheet !== sheet) sheetIndexCache = buildSheetIndex(sheet)
  return sheetIndexCache
}

export function collectMatches(q) {
  const needle = String(q || '').toLowerCase()
  const out = []
  if (S.doc?.kind !== 'pdf') {
    // 普通文档按实际渲染后的文字计数，和下面 Range 选区用的是同一份文本节点偏移表。
    const idx = getSheetIndex(true)
    if (!idx || !needle) return out
    const hay = idx.text.toLowerCase()
    let i = 0
    while (out.length < 800 && (i = hay.indexOf(needle, i)) !== -1) {
      out.push({ page: 1, ordinal: out.length })
      i += Math.max(1, needle.length)
    }
    return out
  }
  for (const p of S.doc?.pages || []) {
    const hay = (p.text || '').toLowerCase()
    let i = 0
    let ordinal = 0
    while (out.length < 800 && (i = hay.indexOf(needle, i)) !== -1) {
      out.push({ page: p.no, ordinal })
      ordinal++
      i += Math.max(1, needle.length)
    }
  }
  return out
}

export function runSearch(q) {
  S.searchQ = q
  sheetIndexCache = null
  S.matches = q ? collectMatches(q) : []
  S.matchIdx = S.matches.length ? 0 : -1
  if (!S.matches.length) {
    $('#search-count').textContent = q ? '0/0' : ''
    document.querySelectorAll('.search-hit').forEach((x) => x.remove())
    return
  }
  jumpMatch(0)
}

export async function jumpMatch(dir) {
  if (!S.matches.length) return
  const total = S.matches.length
  S.matchIdx = dir === 0 ? 0 : (S.matchIdx + dir + total) % total
  const m = S.matches[S.matchIdx]
  $('#search-count').textContent = `${S.matchIdx + 1}/${total}`
  const q = S.searchQ
  if (!q) return
  document.querySelectorAll('.search-hit.current').forEach((x) => x.remove())
  if (S.doc.kind === 'pdf') {
    deps.gotoPage(m.page)
    const pageEl = await waitPageRendered(m.page)
    paintInPage(pageEl, q, m.ordinal || 0)
    pageEl?.scrollIntoView({ block: 'center' })
  } else {
    paintInSheet(q, m.ordinal || 0)
  }
}

export async function waitPageRendered(n, timeout = 2500) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    const el = document.querySelector(`.page[data-page="${n}"]`)
    if (el && el.querySelectorAll('.textLayer span').length) return el
    await sleep(80)
  }
  return document.querySelector(`.page[data-page="${n}"]`)
}

export function paintRects(container, rects, active = false) {
  const cr = container.getBoundingClientRect()
  for (const r of rects) {
    if (!r.width || !r.height) continue
    const d = document.createElement('div')
    d.className = 'search-hit' + (active ? ' current' : '')
    d.style.left = ((r.left - cr.left) / cr.width) * 100 + '%'
    d.style.top = ((r.top - cr.top) / cr.height) * 100 + '%'
    d.style.width = (r.width / cr.width) * 100 + '%'
    d.style.height = (r.height / cr.height) * 100 + '%'
    container.appendChild(d)
  }
}

export function paintInPage(pageEl, q, activeOrdinal = 0) {
  if (!pageEl) return
  document.querySelectorAll('.page .search-hit').forEach((x) => x.remove())
  const layer = pageEl.querySelector('.textLayer')
  if (!layer) return
  const spans = [...layer.querySelectorAll('span')]
  let text = ''
  const starts = []
  for (const s of spans) {
    starts.push(text.length)
    text += s.textContent
  }
  const low = text.toLowerCase()
  const ql = q.toLowerCase()
  let i = 0
  let ordinal = 0
  while (ordinal < 200 && (i = low.indexOf(ql, i)) !== -1) {
    const end = i + q.length
    let si = 0
    while (si + 1 < spans.length && starts[si + 1] <= i) si++
    let ei = si
    while (ei + 1 < spans.length && starts[ei + 1] < end) ei++
    const sNode = spans[si]?.firstChild
    const eNode = spans[ei]?.firstChild
    if (sNode && eNode) {
      const range = document.createRange()
      try {
        range.setStart(sNode, Math.max(0, i - starts[si]))
        range.setEnd(eNode, Math.min(eNode.length, end - starts[ei]))
        paintRects(pageEl, [...range.getClientRects()], ordinal === activeOrdinal)
      } catch {}
    }
    ordinal++
    i += Math.max(1, q.length)
  }
}

export function paintInSheet(q, activeOrdinal = 0) {
  const sheet = $('#sheet')
  if (!sheet) return
  document.querySelectorAll('#sheet .search-hit').forEach((x) => x.remove())
  const idx = getSheetIndex()
  if (!idx || !idx.nodes.length) return
  const needle = String(q || '').toLowerCase()
  if (!needle) return
  const hay = idx.text.toLowerCase()
  let i = -1
  let from = 0
  for (let k = 0; k <= activeOrdinal; k++) {
    i = hay.indexOf(needle, from)
    if (i < 0) return
    from = i + Math.max(1, needle.length)
  }
  const end = i + needle.length
  let si = 0
  while (si + 1 < idx.nodes.length && idx.starts[si + 1] <= i) si++
  let ei = si
  while (ei + 1 < idx.nodes.length && idx.starts[ei + 1] < end) ei++
  const range = document.createRange()
  try {
    range.setStart(idx.nodes[si], Math.max(0, i - idx.starts[si]))
    range.setEnd(idx.nodes[ei], Math.min(idx.nodes[ei].length, end - idx.starts[ei]))
  } catch {
    return
  }
  paintRects(sheet, [...range.getClientRects()], true)
  range.startContainer.parentElement?.scrollIntoView({ block: 'center' })
}
// 搜索框与按钮的事件绑定（原来写在 app.js 的 bind() 里）
export function bindSearch() {
  $('#search-input').addEventListener('input', () => {
    clearTimeout(searchTimer)
    searchTimer = setTimeout(() => runSearch($('#search-input').value.trim()), 220)
  })
  $('#search-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      jumpMatch(e.shiftKey ? -1 : 1)
    }
  })
  $('#search-next').addEventListener('click', () => jumpMatch(1))
  $('#search-prev').addEventListener('click', () => jumpMatch(-1))
  $('#search-close').addEventListener('click', closeSearch)
}