/* 追问树视图：渲染、增量更新、节点操作、定位（从 app.js 抽出）
 * 对 composer / viewer 的依赖通过 setTreeDeps 注入，避免循环引用。 */
import { $, esc, trunc, usageLine } from './util.js'
import { S } from './state.js'
import { renderMarkdown, enhanceCodeBlocks } from './markdown.js'
import { apiFetch } from './api.js'
import { enhanceChemBlocks } from '../chem.js'
import { enhancePlotBlocks } from '../plot.js'
import { toast, uiConfirm, updateChip } from './ui.js'

let deps = {
  resumeNode: () => {},
  currentPage: () => 1,
  gotoPage: () => {}
}
export function syncTreeGap() {
  const c = $('#composer')
  const t = $('#tree')
  if (!c || !t) return
  t.style.paddingBottom = `${Math.round(c.offsetHeight + 28)}px`
}

export function setTreeDeps(next) {
  deps = { ...deps, ...next }
}

/* ================= 追问树 ================= */
// Avoid building thousands of KaTeX elements before the first document paint.
const answerHTML = new Map()
const surfaceStyle = document.createElement('style')
surfaceStyle.textContent = '.tree-surface{position:absolute;inset:0;overflow:auto;padding:12px 28px;contain:layout paint}'
document.head.appendChild(surfaceStyle)
let answerObserver
const deferredAnswers = new WeakMap()
// A parked tree belongs to a single viewer cache entry. Only reuse an exact snapshot.
export function parkTree() {
  if (!answerObserver) return null
  const root = $('#tree')
  const nodes = Object.values(S.tree.nodes)
  if (nodes.some(n=>n.status==='streaming') || root.querySelector('canvas, iframe, video, .streaming, .plot-board') ||
      root.getElementsByTagName('*').length > 6500) return null
  const signature = JSON.stringify(S.tree)
  if (signature.length > 1200000) return null
  answerObserver.disconnect()
  answerObserver = null
  for (const el of root.querySelectorAll('.armed,.tv-flash')) el.classList.remove('armed','tv-flash')
  const switching = root.classList.contains('is-switching')
  root.removeAttribute('id')
  root.classList.remove('is-switching')
  root.inert = true
  root.style.opacity = '0'
  root.style.contentVisibility = 'hidden'
  const active = document.createElement('div')
  active.id = 'tree'
  active.className = switching ? 'tree-surface is-switching' : 'tree-surface'
  root.before(active)
  return {signature, collapsed:[...S.collapsed], root, tree:S.tree}
}

function paintAnswer(ans, n) {
  deferredAnswers.delete(ans)
  answerObserver?.unobserve(ans)
  if (ans.hasAttribute('data-stub')) {
    const node = ans.parentElement.parentElement
    const card = nodeEl(n, +node.dataset.depth, null, true, node.lastElementChild.childElementCount > 0)
    ans.parentElement.replaceWith(card)
    return
  }
  ans.style.removeProperty('white-space')
  const source = n.answer || ''
  let html = answerHTML.get(source)
  if (html === undefined) {
    html = renderMarkdown(source)
    if (source.length + html.length < 100000 && source.includes('$') && window.katex) {
      if (answerHTML.size >= 16) answerHTML.delete(answerHTML.keys().next().value)
      answerHTML.set(source,html)
    }
  }
  ans.innerHTML = html
  enhanceChemBlocks(ans)
  enhancePlotBlocks(ans)
  enhanceCodeBlocks(ans)
}

export function treeAnchor(root) {
  if (!answerObserver || !root?.scrollTop) return null
  const top = root.getBoundingClientRect().top
  for (const card of root.querySelectorAll('.node-card')) {
    const r = card.getBoundingClientRect()
    if (r.height && r.bottom > top + 1) return { id: card.parentElement.dataset.id, offset: r.top - top }
  }
  return null
}

export function restoreTree(root, anchor, fallback = 0) {
  if (anchor && answerObserver) {
    const card = root.querySelector('.node[data-id="'+CSS.escape(anchor.id)+'"] > .node-card')
    if (card && card.offsetHeight) {
      root.scrollTop += card.getBoundingClientRect().top - root.getBoundingClientRect().top - anchor.offset
      return
    }
  }
  root.scrollTop = fallback
}

function observeAnswers(root) {
  const pending = new Set()
  let scheduled = false
  const io = new IntersectionObserver(entries => {
    if (io !== answerObserver) return
    for (const e of entries) {
      if (e.isIntersecting) pending.add(e.target)
      else pending.delete(e.target)
    }
    if (!scheduled && pending.size) {
      scheduled = true
      requestAnimationFrame(drain)
    }
  }, {root, rootMargin:'800px 0px'})
  function drain() {
    if (io !== answerObserver) return
    const top = root.getBoundingClientRect().top
    const bottom = top + root.clientHeight
    const ordered = [...pending].map(ans => {
      const r = ans.getBoundingClientRect()
      return {ans, distance: Math.max(0, top-r.bottom, r.top-bottom)}
    }).sort((a,b)=>a.distance-b.distance)
    const anchor = treeAnchor(root)
    const start = performance.now()
    for (const {ans, distance} of ordered) {
      if (distance > 0 && root.classList.contains('is-switching')) break
      pending.delete(ans)
      const n = deferredAnswers.get(ans)
      if (!n || !ans.isConnected) continue
      paintAnswer(ans,n)
      if (performance.now()-start >= 8) break
    }
    if (anchor) restoreTree(root, anchor)
    scheduled = pending.size > 0
    if (scheduled) requestAnimationFrame(drain)
  }
  return io
}

export function renderTree({ preserve = true, focusId, parked } = {}) {
  const treeRoot = $('#tree')
  if (!treeRoot.classList.contains('tree-surface')) {
    const surface = document.createElement('div')
    surface.style.cssText = 'position:relative;flex:1;min-height:0'
    treeRoot.before(surface)
    treeRoot.classList.add('tree-surface')
    surface.appendChild(treeRoot)
  }
  const anchor = preserve ? treeAnchor(treeRoot) : null
  answerObserver?.disconnect()
  answerObserver = null
  const prevTop = preserve && treeRoot ? treeRoot.scrollTop : 0
  const prevLeft = preserve && treeRoot ? treeRoot.scrollLeft : 0
  const g = (S.groups || []).find((x) => (x.docIds || []).includes(S.doc?.id))
  const tag = $('#tree-group')
  if (tag) {
    tag.hidden = !g
    tag.textContent = g ? g.name : ''
  }
  const nodes = Object.values(S.tree.nodes || {})
  $('#node-count').textContent = nodes.length ? `(${nodes.length})` : ''
  const locate = $('#btn-locate')
  if (locate) locate.hidden = !nodes.length
  const root = $('#tree')
  root.innerHTML = ''
  if (!nodes.length) {
    parked?.root.remove()
    root.innerHTML = '<div class="tree-empty">还没有追问。<br>在文档里选中一段文字试试。</div>'
    return
  }
  if (parked && parked.collapsed.length === S.collapsed.size &&
      parked.collapsed.every(id=>S.collapsed.has(id)) && parked.signature === JSON.stringify(S.tree) &&
      parked.signature === JSON.stringify(parked.tree)) {
    S.tree = parked.tree
    const switching = root.classList.contains('is-switching')
    root.remove()
    const active = parked.root
    parked.root = null
    active.id = 'tree'
    active.classList.toggle('is-switching',switching)
    active.inert = false
    active.style.opacity = ''
    active.style.contentVisibility = ''
    answerObserver = observeAnswers(active)
    for (const ans of active.querySelectorAll('[data-stub]')) answerObserver.observe(ans)
    syncTreeGap()
    return
  }
  parked?.root.remove()
  if (nodes.length >= 12 && window.IntersectionObserver) answerObserver = observeAnswers(root)
  const kids = new Map()
  for (const n of nodes) {
    const k = n.parentId && S.tree.nodes[n.parentId] ? n.parentId : 'root'
    if (!kids.has(k)) kids.set(k, [])
    kids.get(k).push(n)
  }
  for (const arr of kids.values()) arr.sort((a, b) => a.createdAt - b.createdAt)

  const build = (parent, depth) => {
    const arr = kids.get(parent) || []
    for (const n of arr) root.appendChild(nodeEl(n, depth, kids))
  }
  build('root', 0)
  const observer = answerObserver
  if (observer) {
    const id = focusId || anchor?.id
    const ans = id ? root.querySelector('.node[data-id="'+CSS.escape(id)+'"] > .node-card > .answer') : root.querySelector('.answer')
    if (ans && deferredAnswers.has(ans)) paintAnswer(ans, deferredAnswers.get(ans))
    // Finish visible answers as a batch. The observer handles the overscan after reveal.
    if (!id) {
      const bottom = root.getBoundingClientRect().bottom
      const visible = []
      for (const el of root.querySelectorAll('[data-stub]')) {
        const rect = el.getBoundingClientRect()
        if (rect.top >= bottom) break
        if (rect.height) visible.push(el)
      }
      for (const el of visible) paintAnswer(el,deferredAnswers.get(el))
    }
  }
  syncTreeGap()
  if (preserve) {
    requestAnimationFrame(() => {
      if (!treeRoot || !S.doc || observer !== answerObserver) return
      restoreTree(treeRoot,anchor,prevTop)
      treeRoot.scrollLeft = prevLeft
    })
  }
}

/* ---------- 增量更新：提问流式返回时只动一个节点，不再整棵树重建 ---------- */
export function kidsMap() {
  const kids = new Map()
  for (const n of Object.values(S.tree.nodes || {})) {
    const k = n.parentId && S.tree.nodes[n.parentId] ? n.parentId : 'root'
    if (!kids.has(k)) kids.set(k, [])
    kids.get(k).push(n)
  }
  for (const arr of kids.values()) arr.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
  return kids
}

export function nodeDepth(id) {
  let d = 0
  let cur = S.tree.nodes[id]
  while (cur && cur.parentId && S.tree.nodes[cur.parentId] && d < 40) {
    d++
    cur = S.tree.nodes[cur.parentId]
  }
  return d
}

export function syncTreeMeta() {
  const nodes = Object.values(S.tree.nodes || {})
  const count = $('#node-count')
  if (count) count.textContent = nodes.length ? `(${nodes.length})` : ''
  const locate = $('#btn-locate')
  if (locate) locate.hidden = !nodes.length
  if (!nodes.length) {
    const root = $('#tree')
    if (root) root.innerHTML = '<div class="tree-empty">还没有追问。<br>在文档里选中一段文字试试。</div>'
  }
  syncTreeGap()
}

export function appendNodeEl(n) {
  const root = $('#tree')
  if (!root) return
  const kids = kidsMap()
  const el = nodeEl(n, nodeDepth(n.id), kids)
  if (!n.parentId) {
    if (!root.querySelector('.node')) root.innerHTML = ''
    root.appendChild(el)
  } else {
    const parentEl = document.querySelector(`#tree .node[data-id="${n.parentId}"]`)
    if (!parentEl) return renderTree()
    let box = parentEl.querySelector(':scope > .children')
    if (!box) {
      box = document.createElement('div')
      box.className = 'children'
      parentEl.appendChild(box)
    }
    box.appendChild(el)
  }
  syncTreeMeta()
}

export function refreshNodeEl(n) {
  const el = document.querySelector(`#tree .node[data-id="${n.id}"]`)
  if (!el) return renderTree()
  el.replaceWith(nodeEl(n, nodeDepth(n.id), kidsMap()))
  syncTreeMeta()
}

export function nodeEl(n, depth, kids, cardOnly = false, hasKids = !!kids?.get(n.id)?.length) {
  const el = document.createElement('div')
  el.className = 'node' + (S.collapsed.has(n.id) ? ' collapsed' : '')
  el.dataset.id = n.id
  el.dataset.depth = depth

  const card = document.createElement('div')
  card.className = 'node-card'

  if (answerObserver && kids && !cardOnly && n.status !== 'streaming' && n.answer) {
    const q = document.createElement('div')
    q.className = 'node-q'
    q.textContent = n.question
    const ans = document.createElement('div')
    ans.className = 'answer markdown'
    ans.dataset.stub = ''
    ans.style.whiteSpace = 'pre-wrap'
    ans.textContent = n.answer
    card.append(q,ans)
    deferredAnswers.set(ans,n)
    answerObserver.observe(ans)
    return connect(card)
  }

  const top = document.createElement('div')
  top.className = 'node-top'
  if (n.anchor?.kind === 'answer') {
    top.innerHTML = `<span class="quote">「${esc(trunc(n.anchor.quote, 40))}」</span><span class="page-tag alt">追问</span>`
  } else if (n.anchor?.quote) {
    top.innerHTML = `<span class="quote" title="点击定位原文">「${esc(trunc(n.anchor.quote, 40))}」</span>` +
      (n.anchor.page ? `<span class="page-tag">P${n.anchor.page}</span>` : '')
  } else {
    top.innerHTML = `<span class="page-tag">全文</span>`
  }
  if (hasKids) {
    const c = document.createElement('button')
    c.className = 'collapse'
    c.textContent = S.collapsed.has(n.id) ? '▸' : '▾'
    c.addEventListener('click', () => {
      if (S.collapsed.has(n.id)) S.collapsed.delete(n.id)
      else S.collapsed.add(n.id)
      renderTree()
    })
    top.appendChild(c)
  }
  card.appendChild(top)

  const q = document.createElement('div')
  q.className = 'node-q'
  q.textContent = n.question || '（无问题）'
  card.appendChild(q)

  if (n.reasoning) {
    const th = document.createElement('details')
    th.className = 'think'
    th.innerHTML = `<summary>思考过程 · ${n.reasoning.length} 字</summary><pre>${esc(n.reasoning)}</pre>`
    card.appendChild(th)
  }

  const ans = document.createElement('div')
  ans.className = 'answer markdown' + (n.status === 'streaming' ? ' streaming' : '')
  paintAnswer(ans,n)
  card.appendChild(ans)

  const acts = document.createElement('div')
  acts.className = 'node-actions'
  acts.innerHTML = (n.stopped ? '<button data-act="resume">继续</button>' : '') + `<button data-act="again">追问</button><button data-act="copy">复制</button><button data-act="del">删除</button>`
  acts.querySelector('[data-act="resume"]')?.addEventListener('click', () => deps.resumeNode(n.id))
  acts.querySelector('[data-act="again"]').addEventListener('click', () => {
    S.pendingParent = n.id
    S.pendingAnchor = { kind: 'answer', nodeId: n.id, quote: '', page: n.anchor?.page || deps.currentPage() }
    updateChip()
  })
  acts.querySelector('[data-act="copy"]').addEventListener('click', async () => {
    await navigator.clipboard.writeText(n.answer || '')
    toast('已复制')
  })
  const usageEl = document.createElement('div')
  usageEl.className = 'node-usage'
  usageEl.textContent = usageLine(n.usage)
  usageEl.hidden = !usageEl.textContent
  card.appendChild(usageEl)
  acts.querySelector('[data-act="del"]').addEventListener('click', async () => {
    if (!(await uiConfirm('删除这条追问及其子分支？', { title: '删除追问', okText: '删除' }))) return
    await apiFetch('/api/node/delete', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ docId: S.doc.id, nodeId: n.id })
    })
    const dead = new Set([n.id])
    let grew = true
    while (grew) {
      grew = false
      for (const x of Object.values(S.tree.nodes)) {
        if (x.parentId && dead.has(x.parentId) && !dead.has(x.id)) {
          dead.add(x.id)
          grew = true
        }
      }
    }
    for (const id of dead) delete S.tree.nodes[id]
    // 待追问指向被删掉的节点时必须清空：否则下一次提问会挂到一个不存在的父节点上，
    // 新节点在树里渲染不出来（看起来像「追问按钮坏了」，v149~v150 用户报过）
    if (S.pendingParent && dead.has(S.pendingParent)) {
      S.pendingParent = null
      S.pendingAnchor = null
      S.pendingShot = null
      updateChip()
      toast('已删除，并清空挂在这条上的追问')
    }
    renderTree()
    // 原生 confirm() 会把焦点丢到 body，删完把焦点还给输入框
  })
  card.appendChild(acts)

  if (n.anchor?.kind === 'doc' && n.anchor.rects) {
    top.querySelector('.quote')?.addEventListener('click', () => locate(n.anchor))
  }

  return cardOnly ? card : connect(card)

  function connect(card) {
    const children = document.createElement('div')
    children.className = 'children'
    for (const c of (kids.get(n.id) || [])) children.appendChild(nodeEl(c, depth + 1, kids))
    el.append(card, children)
    return el
  }
}

export function locate(anchor) {
  const pageEl = document.querySelector(`.page[data-page="${anchor.page}"]`)
  if (!pageEl) return
  pageEl.scrollIntoView({ block: 'center', behavior: 'smooth' })
  for (const old of document.querySelectorAll('.anchor-hl')) old.remove()
  setTimeout(() => {
    for (const r of anchor.rects || []) {
      const d = document.createElement('div')
      d.className = 'anchor-hl'
      d.style.left = r.x * 100 + '%'
      d.style.top = r.y * 100 + '%'
      d.style.width = r.w * 100 + '%'
      d.style.height = r.h * 100 + '%'
      pageEl.appendChild(d)
    }
    setTimeout(() => document.querySelectorAll('.anchor-hl').forEach((x) => x.remove()), 2600)
  }, 280)
}
