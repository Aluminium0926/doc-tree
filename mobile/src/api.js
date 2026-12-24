// 本地 API：把前端的 /api/* 请求映射到 IndexedDB + 浏览器内解析 + 模型代理
import * as db from './db.js'
import { extract } from './extract.js'
import { publicConfig, readConfig, writeConfig } from './config.js'
import { chat, streamChat, streamChatWithTools, ocrImage, webResearch } from './llm.js'
import { webToolSpecs, searchWeb, fetchWeb } from './websearch.js'
import { buildAskMessages, buildSummaryMessages, treeToMarkdown, TOOL_SPECS, execTool, resolveToolDoc, safeSlice } from './context.mjs'
import { appendUsage, collectUsageRecords } from './usage.js'

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache' }
  })

function hex(n = 6) {
  const a = new Uint8Array(n)
  crypto.getRandomValues(a)
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('')
}

function headerOf(init, name) {
  const h = init?.headers
  if (!h) return ''
  if (typeof h.get === 'function') return h.get(name) || ''
  for (const k of Object.keys(h)) if (k.toLowerCase() === name.toLowerCase()) return h[k]
  return ''
}

async function bodyBytes(init) {
  const b = init?.body
  if (!b) return new ArrayBuffer(0)
  if (b instanceof ArrayBuffer) return b
  if (b instanceof Blob) return await b.arrayBuffer()
  if (typeof b === 'string') return new TextEncoder().encode(b).buffer
  if (b instanceof Uint8Array) return b.buffer
  return new ArrayBuffer(0)
}

async function bodyJson(init) {
  const b = init?.body
  if (!b) return {}
  if (typeof b === 'string') return JSON.parse(b)
  return JSON.parse(new TextDecoder().decode(await bodyBytes(init)))
}

const fileUrls = new Map()

export async function fileUrl(id) {
  if (fileUrls.has(id)) return fileUrls.get(id)
  const f = await db.getFile(id)
  if (!f) throw new Error('文件不存在')
  const url = URL.createObjectURL(f.blob)
  fileUrls.set(id, url)
  return url
}

const summaryTasks = new Map()
function makeSummary(docOrId) {
  const id = typeof docOrId === 'string' ? docOrId : docOrId?.id
  if (!id) return Promise.resolve()
  if (summaryTasks.has(id)) return summaryTasks.get(id)
  const p = (async () => {
    const doc = await db.getDoc(id)
    if (!doc || doc.kind === 'image' || String(doc.summary || '').trim()) return
    const hash = String(doc.hash || '')
    let raw = ''
    try {
      raw = await chat(buildSummaryMessages(doc), { maxTokens: 700, effort: 'low' })
    } catch (e) {
      console.warn('[summary] failed:', e.message)
      return
    }
    const summary = String(raw || '').trim()
    if (!summary) return
    // 模型等待期间可能已改高亮/隐藏/指令/删除；事务内重读，只更新仍匹配的摘要。
    await db.updateDoc(id, (latest) => {
      if (!latest || latest.kind === 'image') return null
      if (String(latest.hash || '') !== hash) return null
      if (String(latest.summary || '').trim()) return null
      latest.summary = summary
      return latest
    })
  })().finally(() => {
    if (summaryTasks.get(id) === p) summaryTasks.delete(id)
  })
  summaryTasks.set(id, p)
  return p
}

function sseResponse(run) {
  const stream = new ReadableStream({
    async start(controller) {
      const enc = new TextEncoder()
      const send = (obj) => controller.enqueue(enc.encode(`data: ${JSON.stringify(obj)}\n\n`))
      try {
        await run(send)
      } catch (e) {
        send({ type: 'error', message: String(e?.message || e) })
      } finally {
        controller.close()
      }
    }
  })
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' }
  })
}

async function imageDocDataUrl(doc) {
  try {
    const f = await db.getFile(doc.id)
    if (!f?.blob) return null
    const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp' }[doc.ext] || 'image/png'
    return await new Promise((resolve) => {
      const r = new FileReader()
      r.onload = () => resolve(String(r.result || '').replace(/^data:[^;]+/, 'data:' + mime))
      r.onerror = () => resolve(null)
      r.readAsDataURL(f.blob)
    })
  } catch {
    return null
  }
}

const MAX_PAGE_IMAGES = 3

function pageImageMode(cfg) {
  return cfg?.pageImage === 'never' || cfg?.pageImage === 'always' ? cfg.pageImage : 'auto'
}

function pageImagesAllowed(cfg) {
  return pageImageMode(cfg) !== 'never'
}

function wantPageImage(cfg, reason) {
  const mode = pageImageMode(cfg)
  if (mode === 'never') return false
  if (mode === 'always') return true
  return reason === 'ask' || reason === 'empty-text'
}

async function pageImageForDoc(target, pageNo) {
  if (!target) return null
  if (target.kind === 'image') return imageDocDataUrl(target)
  if (target.kind === 'pdf') return globalThis.__dtPageImage?.(Math.max(1, Number(pageNo) || 1), target.id)
  return null
}

function toolSpecsForCfg(cfg, webSearch) {
  const base = pageImagesAllowed(cfg) ? TOOL_SPECS : TOOL_SPECS.filter((s) => s.name !== 'read_page_image')
  return webSearch ? [...base, ...webToolSpecs()] : base
}

async function execWithPageImage(docs, docId, name, args, cfg, imageState) {
  if (name === 'read_page_image') {
    if (!pageImagesAllowed(cfg)) return '当前设置已禁用页图，不能查看或渲染页面图像；请仅依据可读文字回答。'
    const target = resolveToolDoc(docs, args?.doc, docId)
    if (!target) return '当前没有可读文档'
    if (target.kind !== 'pdf' && target.kind !== 'image') return '这份文档没有可渲染的页面（不是 PDF/图片）'
    if (imageState && imageState.imagesLeft <= 0) {
      return `本轮已看过 ${MAX_PAGE_IMAGES} 张页图，不能再附截图；请根据已有信息作答。`
    }
    const pageNo = Math.max(1, Number(args?.page) || 1)
    const img = await pageImageForDoc(target, pageNo).catch(() => null)
    if (!img) return `《${target.title}》第 ${pageNo} 页渲染失败，可能文件损坏`
    if (imageState) imageState.imagesLeft--
    return { text: `《${target.title}》第 ${pageNo} 页的截图如下（共 ${(target.pages || []).length} 页）。`, image: img }
  }
  const out = await execTool(docs, docId, name, args)
  if (name === 'read_page' && args && args.page) {
    const target = resolveToolDoc(docs, args.doc, docId)
    if (!target || (target.kind !== 'pdf' && target.kind !== 'image')) return out
    const page = (target.pages || []).find((p) => p.no === Number(args.page))
    const emptyText = !page || String(page.text || '').trim().length < 120
    if (!wantPageImage(cfg, emptyText ? 'empty-text' : 'tool')) return out
    if (imageState && imageState.imagesLeft <= 0) return out
    const img = await pageImageForDoc(target, args.page).catch(() => null)
    if (img) {
      if (imageState) imageState.imagesLeft--
      return { text: out, image: img }
    }
  }
  if (name === 'read_pages' && pageImagesAllowed(cfg)) {
    const target = resolveToolDoc(docs, args?.doc, docId)
    if (!target || !['pdf', 'image'].includes(target.kind)) return out
    const from = Math.max(1, Number(args?.from) || 1)
    const to = Math.min(Number(args?.to) || from, from + 2)
    const images = []
    const numbers = []
    for (const page of target.pages || []) {
      if (imageState.imagesLeft <= 0) break
      if (page.no < from || page.no > to) continue
      const sparse = String(page.text || '').trim().length < 120
      if (!wantPageImage(cfg, sparse ? 'empty-text' : 'tool')) continue
      const img = await pageImageForDoc(target, page.no).catch(() => null)
      if (!img) continue
      images.push(img)
      numbers.push(page.no)
      imageState.imagesLeft--
    }
    if (images.length) return { text: out + '\n附图页码（按顺序）：' + numbers.join('、'), images }
  }
  return out
}

async function handleAsk(init) {
  const body = await bodyJson(init)
  const doc = await db.getDoc(body.docId)
  if (!doc) return json({ error: '文档不存在' }, 404)

  if (!doc.summary) makeSummary(doc)

  const group = groupOfDoc(doc.id)
  let docs = [doc]
  if (group) docs = (await Promise.all(group.docIds.map((id) => db.getDoc(id)))).filter(Boolean)
  const knowledgeDocs = await knowledgeDocsFor(docs)
  const toolDocs = [...docs, ...knowledgeDocs]
  const knowledgeIds = contextKnowledgeIds(docs)
  if (knowledgeIds.length) ensureMobileOcr(knowledgeIds).catch(() => {})

  const tree = await docTree(body.docId)
  const cfg = readConfig()
  const allowPageImage = pageImagesAllowed(cfg)
  const imageState = { imagesLeft: MAX_PAGE_IMAGES }
  const id = hex(6)
  let pageImage = body.image || null
  if (pageImage) imageState.imagesLeft--
  if (!pageImage && (doc.kind === 'pdf' || doc.kind === 'image') && wantPageImage(cfg, 'ask')) {
    try {
      pageImage = await pageImageForDoc(doc, body.anchor?.page || 1)
    } catch {}
    if (pageImage) imageState.imagesLeft--
  }
  if (body.web && !/deepseek\.com/i.test(String(cfg.baseUrl))) {
    return json({ error: '联网搜索仅支持 DeepSeek 官方接口' }, 400)
  }
  const webSearch = Boolean(body.web)
  const useModel = pageImage ? cfg.visionModel || cfg.model : cfg.model
  const provider = pageImage
    ? { baseUrl: cfg.visionBaseUrl || cfg.baseUrl, apiKey: cfg.visionApiKey || cfg.apiKey, format: cfg.visionFormat || cfg.apiFormat }
    : null
  const node = {
    id,
    docId: body.docId,
    parentId: body.parentId || null,
    anchor: body.anchor || { kind: 'doc', page: 1, quote: '' },
    question: safeSlice(body.question || '请讲解这段内容', 0, 2000),
    answer: '',
    model: useModel,
    status: 'streaming',
    createdAt: Date.now()
  }
  if (body.image) node.hadImage = true
  await withTreeWriteLock(() =>
    db.updateTree(treeKeyForDoc(body.docId), (latest) => {
      latest.nodes[id] = node
      return latest
    })
  )

  const ac = new AbortController()
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    try { ac.abort() } catch {}
  }, 120000)
  const onAbort = () => ac.abort()
  if (init?.signal) {
    if (init.signal.aborted) ac.abort()
    else init.signal.addEventListener('abort', onAbort, { once: true })
  }

  return sseResponse(async (send) => {
    send({ type: 'meta', node })
    const addSources = (list) => {
      const seen = new Set((node.sources || []).map((x) => x.url))
      for (const x of Array.isArray(list) ? list : []) {
        const c = x.url_citation || x
        if (!c.url || seen.has(c.url)) continue
        seen.add(c.url)
        ;(node.sources ||= []).push({ url: c.url, title: c.title || c.url })
      }
      if (node.sources?.length) send({ type: 'web-sources', sources: node.sources })
    }
    try {
      const messages = buildAskMessages({ docs, tree, node, image: pageImage, webSearch, allowPageImage, knowledgeDocs })
      const usage = await streamChatWithTools(
        messages,
        (d) => {
          node.answer += d
          send({ type: 'delta', text: d })
        },
        {
          signal: ac.signal,
          model: useModel,
          provider,
          specs: toolSpecsForCfg(cfg, webSearch),
          exec: async (name, args) => {
            if (name === 'web_search' && webSearch) {
              send({ type: 'web', status: 'searching' })
              const r = await searchWeb(cfg, args)
              addSources(r.sources)
              return JSON.stringify({ results: r.results })
            }
            if (name === 'web_fetch' && webSearch) {
              send({ type: 'web', status: 'reading' })
              const r = await fetchWeb(cfg, args)
              addSources(r.sources)
              return JSON.stringify({ title: r.title, url: r.url, content: r.content })
            }
            return execWithPageImage(toolDocs, doc.id, name, args, cfg, imageState)
          },
          onTool: (t) => send({ type: 'tool', name: t.name, args: t.args }),
          onReasoning: (t) => {
            node.reasoning = (node.reasoning || '') + t
            send({ type: 'reasoning', text: t })
          }
        }
      )
      if (usage) {
        appendUsage(node, usage, { docId: doc.id })
        send({ type: 'usage', usage: node.usage })
      }
      if (node.sources?.length) {
        const seen = new Set()
        const uniq = node.sources.filter((x) => (seen.has(x.url) ? false : (seen.add(x.url), true)))
        const extra = '\n\n---\n**来源**\n' + uniq.map((x) => `- [${x.title || x.url}](${x.url})`).join('\n')
        node.answer += extra
        send({ type: 'delta', text: extra })
      }
    } catch (e) {
      if (timedOut) {
        node.error = '请求超时（120 秒），已中止'
        send({ type: 'error', message: node.error })
      } else if (ac.signal.aborted) {
        node.stopped = true
        send({ type: 'stopped' })
      } else {
        node.error = String(e.message || e)
        send({ type: 'error', message: node.error })
      }
    }
    clearTimeout(timeout)
    if (init?.signal) init.signal.removeEventListener('abort', onAbort)
    if (node.reasoning) node.reasoning = safeSlice(node.reasoning, 0, 6000)
    delete node.status
    await withTreeWriteLock(() =>
      db.updateTree(treeKeyForDoc(body.docId), (latest) => {
        const cur = latest.nodes[node.id]
        if (!cur) return null
        applyTaskNodeFields(cur, node)
        Object.assign(node, cur)
        return latest
      })
    )
    send({ type: 'done', node })
  })
}

async function sha256hex(buf) {
  const data = buf instanceof ArrayBuffer ? buf : buf.buffer
  const d = await crypto.subtle.digest('SHA-256', data)
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// ---------- 文档组（移动端：localStorage + 组树存 trees 库） ----------
const GROUPS_KEY = 'dt:groups'
function readGroups() {
  try {
    const g = JSON.parse(localStorage.getItem(GROUPS_KEY) || '[]')
    return Array.isArray(g) ? g : []
  } catch {
    return []
  }
}
function writeGroups(groups) {
  localStorage.setItem(GROUPS_KEY, JSON.stringify(groups))
}

// 移动端知识库：知识源 id 写在每份文档的 knowledge 字段（组内成员同步为同一份）。
function knowledgeIdsOf(v) {
  return [...new Set((Array.isArray(v) ? v : []).filter((x) => typeof x === 'string' && /^[0-9a-f]{6,32}$/.test(x)))]
}

function contextKnowledgeIds(docs) {
  const ids = []
  for (const d of docs) {
    for (const id of knowledgeIdsOf(d?.knowledge)) if (!ids.includes(id)) ids.push(id)
  }
  return ids.filter((id) => !docs.some((d) => d.id === id))
}

async function knowledgeDocsFor(docs) {
  const ids = contextKnowledgeIds(docs)
  const list = (await Promise.all(ids.map((id) => db.getDoc(id).catch(() => null)))).filter(Boolean)
  return list.filter((k) => !docs.some((d) => d.id === k.id))
}

async function writeTargetKnowledgeMobile(docId, sourceIds) {
  const doc = await db.getDoc(docId).catch(() => null)
  if (!doc) return null
  const groups = readGroups()
  const group = groups.find((g) => g.docIds.includes(docId)) || null
  const targets = group ? [...new Set(group.docIds)] : [docId]
  const targetSet = new Set(targets)
  const valid = []
  for (const id of knowledgeIdsOf(sourceIds)) {
    if (targetSet.has(id)) continue
    if (await db.getDoc(id).catch(() => null)) valid.push(id)
  }
  for (const id of targets) {
    await db.updateDoc(id, (d) => {
      if (!d) return null
      d.knowledge = valid.slice()
      return d
    })
  }
  return { targetIds: targets, knowledge: valid }
}

async function contextKnowledgeFor(docId) {
  const groups = readGroups()
  const group = groups.find((g) => g.docIds.includes(docId)) || null
  const targets = group ? [...new Set(group.docIds)] : [docId]
  const ids = []
  for (const id of targets) {
    const d = await db.getDoc(id).catch(() => null)
    for (const source of knowledgeIdsOf(d?.knowledge)) if (!ids.includes(source)) ids.push(source)
  }
  return { targets, ids: ids.filter((x) => !targets.includes(x)) }
}

// ---------- 知识库 OCR（移动端后台串行） ----------
const OCR_MIN_CHARS = 20
const mobileOcrTasks = new Map()
let mobileOcrQueue = Promise.resolve()

function mobileOcrStatus() {
  return [...mobileOcrTasks.values()].map((t) => ({
    docId: t.docId,
    title: t.title,
    status: t.status,
    done: t.done,
    total: t.total,
    current: t.current,
    error: t.error
  }))
}

function needsMobileOcr(doc, page) {
  if (!page || page.ocr) return false
  if (doc.kind === 'image' && doc.ocr && String(page.text || '').trim()) return false
  if (doc.kind !== 'pdf' && doc.kind !== 'image') return false
  if (doc.kind === 'image' && page.no !== 1) return false
  return String(page.text || '').trim().length < OCR_MIN_CHARS
}

// 同一来源可被多个目标引用。已知引用失效后再查找另一目标。
async function stillReferenced(task) {
  if (readConfig().knowledgeOcr === false) return false
  if (task.owner) {
    const owner = await db.getDoc(task.owner)
    if (owner?.knowledge?.includes(task.docId)) return true
  }
  const owner = (await db.listDocs()).find(d => d.knowledge?.includes(task.docId))
  task.owner = owner?.id
  return Boolean(owner)
}

async function runMobileOcrTask(task) {
  try {
    const doc = await db.getDoc(task.docId)
    if (!doc) {
      mobileOcrTasks.delete(task.docId)
      return
    }
    task.title = doc.title
    const pages = (doc.pages || []).filter((p) => needsMobileOcr(doc, p))
    if (!pages.length) {
      mobileOcrTasks.delete(task.docId)
      return
    }
    task.total = pages.length
    task.status = 'running'
    task.updatedAt = Date.now()
    for (const page of pages) {
      if (!await stillReferenced(task)) return mobileOcrTasks.delete(task.docId)
      task.current = page.no
      const img = await pageImageForDoc(doc, page.no)
      if (!img) throw new Error(`第 ${page.no} 页无法渲染`)
      if (!await stillReferenced(task)) return mobileOcrTasks.delete(task.docId)
      const text = await ocrImage(img)
      if (!await stillReferenced(task)) return mobileOcrTasks.delete(task.docId)
      const saved = await db.updateDoc(task.docId, (latest) => {
        if (!latest) return null
        const p = (latest.pages || []).find((x) => x.no === page.no)
        if (latest.hash !== doc.hash || !needsMobileOcr(latest, p) || p.text !== page.text) return null
        if (text) p.text = text
        p.ocr = true
        p.ocrAt = Date.now()
        if (!text) p.ocrEmpty = true
        return latest
      })
      if (!saved) {
        mobileOcrTasks.delete(task.docId)
        return
      }
      task.done++
      task.updatedAt = Date.now()
    }
    task.status = 'done'
  } catch (e) {
    task.status = 'error'
    task.error = String(e?.message || e).slice(0, 160)
  } finally {
    task.updatedAt = Date.now()
    setTimeout(() => {
      if (mobileOcrTasks.get(task.docId) === task) mobileOcrTasks.delete(task.docId)
    }, 60_000)
  }
}

async function ensureMobileOcr(docIds) {
  if (readConfig().knowledgeOcr === false) return mobileOcrStatus()
  for (const id of Array.isArray(docIds) ? docIds : []) {
    if (!id || mobileOcrTasks.has(id)) continue
    const doc = await db.getDoc(id).catch(() => null)
    if (!doc || mobileOcrTasks.has(id)) continue
    if (!(doc.pages || []).some((p) => needsMobileOcr(doc, p))) continue
    const task = { docId: id, title: doc.title || '', total: 0, done: 0, current: 0, status: 'queued', error: '', updatedAt: Date.now() }
    mobileOcrTasks.set(id, task)
    mobileOcrQueue = mobileOcrQueue.then(() => runMobileOcrTask(task)).catch(() => {})
  }
  return mobileOcrStatus()
}
function groupOfDoc(docId) {
  return readGroups().find((g) => g.docIds.includes(docId)) || null
}
let treeWriteChain = Promise.resolve()
function withTreeWriteLock(fn) {
  const run = treeWriteChain.catch(() => {}).then(fn)
  treeWriteChain = run.catch(() => {})
  return run
}

const TASK_NODE_FIELDS = ['answer', 'reasoning', 'sources', 'usage', 'usageEvents', 'status', 'stopped', 'error']

// 比较结构化节点时忽略对象键顺序，数组顺序仍有意义。
function sameValue(a, b) {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length &&
    keys.every((k) => Object.hasOwn(b, k) && sameValue(a[k], b[k]))
}

class NodeConflict extends Error {}

function mergeNodes(nodes, incoming) {
  for (const [id, node] of Object.entries(incoming || {})) {
    if (Object.hasOwn(nodes, id)) {
      if (!sameValue(nodes[id], node)) throw new NodeConflict('节点 ' + id + ' 存在不同版本，已取消合并，原数据保留。')
    } else nodes[id] = node
  }
}

function changeGroup(fn) {
  return withTreeWriteLock(fn).catch((err) => {
    if (err instanceof NodeConflict) return json({ error: err.message }, 409)
    throw err
  })
}

function treeForSingleDoc(tree, docId) {
  const all = tree?.nodes || {}
  const keep = new Set()
  for (const [id, n] of Object.entries(all)) {
    if (n?.docId !== docId) continue
    // 按映射键追溯，遇到已访问的祖先（包括环）即止。
    let key = id
    while (key && Object.hasOwn(all, key) && !keep.has(key)) {
      keep.add(key)
      key = all[key]?.parentId
    }
  }
  const nodes = {}
  for (const id of keep) nodes[id] = all[id]
  return { nodes }
}

function applyTaskNodeFields(target, source) {
  for (const key of TASK_NODE_FIELDS) {
    if (Object.hasOwn(source, key)) target[key] = source[key]
    else delete target[key]
  }
  return target
}

function treeKeyForDoc(docId) {
  const g = groupOfDoc(docId)
  return g ? 'group:' + g.id : docId
}
async function docTree(docId) {
  return db.getTree(treeKeyForDoc(docId))
}
async function saveDocTree(docId, tree) {
  await db.saveTree(treeKeyForDoc(docId), tree)
}

async function handleApi(path, init) {
  const method = (init?.method || 'GET').toUpperCase()
  const p = new URL(path, location.href).pathname

  if (p === '/api/state' && method === 'GET') {
    const groups = readGroups()
    const flags = (() => { try { return JSON.parse(localStorage.getItem('dt:flags') || '{}') } catch { return {} } })()
    const docs = (await db.listDocs()).map((d) => ({
      ...d,
      groupId: groups.find((g) => g.docIds.includes(d.id))?.id || null
    }))
    const sources = [...new Set(docs.flatMap((d) => (Array.isArray(d.knowledge) ? d.knowledge : [])))]
    if (sources.length) await ensureMobileOcr(sources)
    return json({ docs, groups, flags, ocr: mobileOcrStatus(), config: publicConfig() })
  }

  if (p === '/api/usage' && method === 'GET') {
    const docs = await db.listDocsRaw()
    const groups = readGroups()
    const groupName = new Map(groups.map((g) => [g.id, g.name]))
    const groupOf = new Map()
    for (const g of groups) for (const id of g.docIds || []) groupOf.set(id, g.id)
    const docById = new Map(docs.map((d) => [d.id, d]))
    const seenTrees = new Set()
    const seenEvents = new Map()
    const totals = { input: 0, output: 0, cacheHit: 0, cacheMiss: 0, total: 0, requests: 0, rounds: 0 }
    const dayMap = new Map()
    const docMap = new Map()
    const dayKey = (t2) => {
      const d = new Date(t2)
      const p2 = (n) => String(n).padStart(2, '0')
      return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`
    }
    for (const doc of docs) {
      const treeKey = groupOf.get(doc.id) || doc.id
      if (seenTrees.has(treeKey)) continue
      seenTrees.add(treeKey)
      const tree = await docTree(doc.id)
      for (const record of collectUsageRecords(tree, doc.id)) {
        if (seenEvents.has(record.id)) continue
        seenEvents.set(record.id, record)
      }
    }
    for (const u of seenEvents.values()) {
      totals.input += u.input
      totals.output += u.output
      totals.cacheHit += u.cacheHit
      totals.cacheMiss += u.cacheMiss
      totals.total += u.total
      totals.requests += 1
      totals.rounds += u.rounds || 1
      const dk = dayKey(u.at || Date.now())
      if (!dayMap.has(dk)) dayMap.set(dk, { date: dk, input: 0, output: 0, cacheHit: 0, cacheMiss: 0, total: 0, requests: 0 })
      const dd = dayMap.get(dk)
      dd.input += u.input
      dd.output += u.output
      dd.cacheHit += u.cacheHit
      dd.cacheMiss += u.cacheMiss
      dd.total += u.total
      dd.requests += 1
      const owner = docById.get(u.docId) || doc
      const gid = groupOf.get(owner.id) || null
      const key = gid || owner.id
      if (!docMap.has(key)) {
        docMap.set(key, {
          title: gid ? groupName.get(gid) || owner.title : owner.title || '未知文档',
          total: 0,
          cacheHit: 0,
          cacheMiss: 0,
          requests: 0
        })
      }
      const dm = docMap.get(key)
      dm.total += u.total
      dm.cacheHit += u.cacheHit
      dm.cacheMiss += u.cacheMiss
      dm.requests += 1
    }
    const hitRate = totals.cacheHit + totals.cacheMiss > 0 ? totals.cacheHit / (totals.cacheHit + totals.cacheMiss) : 0
    return json({
      totals: { ...totals, hitRate },
      days: [...dayMap.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-14),
      docs: [...docMap.values()].sort((a, b) => b.total - a.total).slice(0, 8)
    })
  }

  if (p === '/api/config' && method === 'POST') {
    const body = await bodyJson(init)
    const patch = {}
    for (const k of ['baseUrl', 'model', 'visionModel', 'visionBaseUrl', 'apiFormat', 'visionFormat']) {
      if (typeof body[k] === 'string' && body[k].trim()) patch[k] = body[k].trim()
    }
    if (typeof body.apiKey === 'string' && body.apiKey.trim()) patch.apiKey = body.apiKey.trim()
    if (typeof body.visionApiKey === 'string' && body.visionApiKey.trim()) patch.visionApiKey = body.visionApiKey.trim()
    if (typeof body.knowledgeOcr === 'boolean') patch.knowledgeOcr = body.knowledgeOcr
    if (typeof body.visionModel === 'string') patch.visionModel = body.visionModel.trim()
    if (body.visionBaseUrl === '') patch.visionBaseUrl = ''
    if (['low', 'high', 'max'].includes(body.effort)) patch.effort = body.effort
    writeConfig(patch)
    return json({ config: publicConfig() })
  }

  if (p === '/api/import' && method === 'POST') {
    const name = decodeURIComponent(headerOf(init, 'x-filename') || 'document')
    const buf = await bodyBytes(init)
    const ext = (name.match(/\.[^.]+$/) || [''])[0].toLowerCase()
    if (!['.pdf', '.docx', '.doc', '.md', '.markdown', '.txt', '.pptx', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'].includes(ext)) {
      return json({ error: `暂不支持 ${ext || '这个格式'}，目前支持 PDF / Word / Markdown / TXT / PPTX / 图片` }, 415)
    }
    // pdf.js 会把传入的 ArrayBuffer transfer 掉，先固化成 Blob 再解析
    const blob = new Blob([buf])
    const hash = await sha256hex(buf)

    // 同一份文件再次导入（可能之前被移出列表）→ 复用原文档，提问树还在
    for (const d of await db.listDocsRaw()) {
      let h = d.hash
      if (!h) {
        try {
          const f = await db.getFile(d.id)
          if (f?.blob) {
            h = await sha256hex(await f.blob.arrayBuffer())
            d.hash = h
            await db.saveDoc(d)
          }
        } catch {}
      }
      if (h !== hash) continue
      const revived = await db.updateDoc(d.id, (latest) => {
        if (!latest) return null
        if (!latest.hash && h) latest.hash = h
        latest.hidden = false
        latest.filename = name
        latest.updatedAt = Date.now()
        return latest
      })
      if (!revived) continue
      makeSummary(revived.id)
      return json({ doc: { id: d.id, title: d.title, kind: d.kind, pages: (d.pages || []).length }, revived: true })
    }

    const { kind, pages } = await extract(buf.slice(0), ext)
    const id = hex(6)
    await db.saveFile(id, blob, ext)
    const doc = {
      id,
      title: name.replace(/\.[^.]+$/, '') || '未命名文档',
      filename: name,
      kind,
      ext,
      pages,
      summary: '',
      bytes: buf.byteLength || buf.length || 0,
      hash,
      hidden: false,
      createdAt: Date.now(),
      updatedAt: Date.now()
    }
    await db.saveDoc(doc)
    if (kind === 'image') {
      try {
        const dataUrl = await imageDocDataUrl(doc)
        const text = await ocrImage(dataUrl)
        if (text) {
          await db.updateDoc(doc.id, latest => {
            if (!latest?.pages?.[0] || latest.pages[0].ocr || latest.pages[0].text) return null
            latest.pages[0].text = text
            latest.pages[0].ocr = true
            latest.ocr = true
            return latest
          })
        }
      } catch (e) {
        console.warn('[ocr]', e)
      }
    }
    makeSummary(doc)
    return json({ doc: { id: doc.id, title: doc.title, kind: doc.kind, pages: pages.length } })
  }

  if (p === '/api/flags' && method === 'POST') {
    const body = await bodyJson(init)
    let flags = {}
    try {
      flags = JSON.parse(localStorage.getItem('dt:flags') || '{}')
    } catch {}
    for (const k of ['welcomeSeen', 'guideSeen']) if (typeof body[k] === 'boolean') flags[k] = body[k]
    localStorage.setItem('dt:flags', JSON.stringify(flags))
    return json({ flags })
  }

  if (p === '/api/group' && method === 'POST') {
    return changeGroup(async () => {
      const body = await bodyJson(init)
      const ids = Array.isArray(body.docIds) ? [...new Set(body.docIds.filter(Boolean))].slice(0, 50) : []
      if (ids.length < 2) return json({ error: '至少选择两份文档' }, 400)
      const groups = readGroups()
      const id = hex(4)
      const nodes = {}
      const selected = new Set(ids)
      const fromGroups = new Set()
      const treeCache = new Map()
      const readG = async (gid) => {
        if (!treeCache.has(gid)) treeCache.set(gid, await db.getTree('group:' + gid))
        return treeCache.get(gid)
      }
      for (const g of groups) {
        const members = g.docIds || []
        const moving = members.filter((d) => selected.has(d))
        if (!moving.length) continue
        for (const docId of moving) fromGroups.add(docId)
        const tree = await readG(g.id)
        if (moving.length === members.length) mergeNodes(nodes, tree.nodes || {})
        else for (const docId of moving) mergeNodes(nodes, treeForSingleDoc(tree, docId).nodes)
      }
      for (const docId of ids) {
        if (fromGroups.has(docId)) continue
        mergeNodes(nodes, (await db.getTree(docId)).nodes || {})
      }
      for (const g of groups) {
        if (!(g.docIds || []).some((d) => selected.has(d))) continue
        const remaining = (g.docIds || []).filter((d) => !selected.has(d))
        if (remaining.length >= 2) {
          g.docIds = remaining
        } else {
          const tree = await readG(g.id)
          for (const docId of remaining) await db.saveTree(docId, structuredClone(tree))
          g.docIds = []
        }
      }
      const kept = groups.filter((g) => (g.docIds || []).length >= 2)
      kept.push({ id, name: String(body.name || '').trim() || `组 ${kept.length + 1}`, docIds: [...ids], createdAt: Date.now() })
      await db.saveTree('group:' + id, { nodes })
      writeGroups(kept)
      return json({ group: kept[kept.length - 1] })
    })
  }

  if (p === '/api/group/update' && method === 'POST') {
    return changeGroup(async () => {
      const body = await bodyJson(init)
      const groups = readGroups()
      const g = groups.find((x) => x.id === body.id)
      const add = Array.isArray(body.add) ? [...new Set(body.add.filter(Boolean))] : []
      const remove = Array.isArray(body.remove) ? [...new Set(body.remove.filter(Boolean))] : []
      if (!g) return json({ error: '分组不存在，请刷新后重试' }, 404)
      if (typeof body.name === 'string' && body.name.trim()) g.name = body.name.trim()
      const tree = await db.getTree('group:' + g.id)
      const removedSnapshot = structuredClone(tree)
      if (remove.some((id) => !g.docIds.includes(id))) {
        return json({ error: '成员已变化，请刷新分组后重试' }, 409)
      }
      g.docIds = (g.docIds || []).filter((d) => !remove.includes(d))

      const addIds = add.filter((d) => !remove.includes(d) && !g.docIds.includes(d))
      const otherAdds = new Map()
      const standaloneAdds = []
      for (const docId of addIds) {
        const other = groups.find((x) => x.id !== g.id && (x.docIds || []).includes(docId))
        if (other) {
          if (!otherAdds.has(other.id)) otherAdds.set(other.id, { group: other, tree: await db.getTree('group:' + other.id), docs: [] })
          otherAdds.get(other.id).docs.push(docId)
        } else {
          standaloneAdds.push(docId)
        }
      }
      for (const info of otherAdds.values()) {
        const members = info.group.docIds || []
        if (info.docs.length === members.length) mergeNodes(tree.nodes, info.tree.nodes || {})
        else for (const docId of info.docs) mergeNodes(tree.nodes, treeForSingleDoc(info.tree, docId).nodes)
      }
      for (const docId of standaloneAdds) mergeNodes(tree.nodes, (await db.getTree(docId)).nodes || {})

      // 全部冲突校验通过后才允许写入独立树。
      for (const docId of remove) await db.saveTree(docId, structuredClone(removedSnapshot))
      for (const docId of standaloneAdds) if (!g.docIds.includes(docId)) g.docIds.push(docId)
      for (const info of otherAdds.values()) {
        const moving = new Set(info.docs)
        info.group.docIds = (info.group.docIds || []).filter((d) => !moving.has(d))
        for (const docId of info.docs) if (!g.docIds.includes(docId)) g.docIds.push(docId)
      }
      for (const x of [...groups]) {
        if (x.id === g.id) continue
        if ((x.docIds || []).length >= 2) continue
        const tx = otherAdds.get(x.id)?.tree || (await db.getTree('group:' + x.id))
        for (const docId of x.docIds || []) await db.saveTree(docId, structuredClone(tx))
        const idx = groups.indexOf(x)
        if (idx >= 0) groups.splice(idx, 1)
      }
      if ((g.docIds || []).length < 2) {
        for (const docId of g.docIds || []) await db.saveTree(docId, structuredClone(tree))
        const idx = groups.indexOf(g)
        if (idx >= 0) groups.splice(idx, 1)
      } else {
        await db.saveTree('group:' + g.id, tree)
      }
      writeGroups(groups)
      return json({ group: groups.find((x) => x.id === g.id) || null, dissolved: !groups.some((x) => x.id === g.id) })
    })
  }

  if (p === '/api/group/dissolve' && method === 'POST') {
    return withTreeWriteLock(async () => {
      const body = await bodyJson(init)
      const groups = readGroups()
      const g = groups.find((x) => x.id === body.id)
      if (!g) return json({ error: '组不存在' }, 404)
      const tree = await db.getTree('group:' + g.id)
      for (const docId of g.docIds) await db.saveTree(docId, structuredClone(tree))
      writeGroups(groups.filter((x) => x.id !== g.id))
      return json({ ok: true })
    })
  }

  if (p === '/api/doc/restore' && method === 'POST') {
    const body = await bodyJson(init)
    await db.setHidden(body.id, false)
    return json({ ok: true })
  }

  if (p === '/api/doc/purge' && method === 'POST') {
    const body = await bodyJson(init)
    await db.deleteDoc(body.id)
    for (const d of await db.listDocsRaw()) {
      if (d.id === body.id || !knowledgeIdsOf(d.knowledge).includes(body.id)) continue
      await db.updateDoc(d.id, (latest) => {
        if (!latest) return null
        latest.knowledge = knowledgeIdsOf(latest.knowledge).filter((x) => x !== body.id)
        return latest
      })
    }
    return json({ ok: true })
  }

  if (p === '/api/knowledge/set' && method === 'POST') {
    return withTreeWriteLock(async () => {
      const body = await bodyJson(init)
      const docId = String(body.docId || '')
      const result = await writeTargetKnowledgeMobile(docId, Array.isArray(body.docIds) ? body.docIds : [])
      if (!result) return json({ error: '文档不存在' }, 404)
      const ocr = await ensureMobileOcr(result.knowledge)
      return json({ ok: true, docIds: result.targetIds, knowledge: result.knowledge, ocr })
    })
  }

  if (p === '/api/knowledge/remove' && method === 'POST') {
    return withTreeWriteLock(async () => {
      const body = await bodyJson(init)
      const docId = String(body.docId || '')
      const current = await contextKnowledgeFor(docId)
      if (!current.targets.length || !(await db.getDoc(docId))) return json({ error: '文档不存在' }, 404)
      const next = body.clear ? [] : current.ids.filter((x) => x !== body.id)
      const result = await writeTargetKnowledgeMobile(docId, next)
      if (!result) return json({ error: '文档不存在' }, 404)
      return json({ ok: true, docIds: result.targetIds, knowledge: result.knowledge })
    })
  }

  {
    const m = p.match(/^\/api\/doc\/([0-9a-f]+)$/)
    if (m && method === 'GET') {
      const doc = await db.getDoc(m[1])
      if (!doc) return json({ error: '文档不存在' }, 404)
      if (doc.kind === 'docx' && doc.ext === '.docx' && doc.pages?.[0]?.wordMath == null) {
        try {
          const { pages } = await extract(await (await db.getFile(doc.id)).blob.arrayBuffer(), '.docx')
          const updated = await db.updateDoc(doc.id, latest => {
            if (latest && latest.pages?.[0]?.wordMath == null && latest.hash === doc.hash) {
              if (pages[0].wordMath) {
                latest.pages = pages
                latest.summary = ''
              } else latest.pages[0].wordMath = false
            }
            return latest
          })
          if (updated) Object.assign(doc, updated)
        } catch (err) { console.warn('DOCX 公式升级失败，保留原文', err.message) }
      }
      return json({ doc, tree: await docTree(m[1]) })
    }
    if (m && method === 'DELETE') {
      await db.setHidden(m[1], true)
      const groups = readGroups()
      let changed = false
      for (const g of groups) {
        if (!g.docIds.includes(m[1])) continue
        g.docIds = g.docIds.filter((d) => d !== m[1])
        changed = true
      }
      if (changed) writeGroups(groups.filter((g) => g.docIds.length > 0))
      return json({ ok: true, hidden: true })
    }
  }

  if (p === '/api/instruction/remove' && method === 'POST') {
    const body = await bodyJson(init)
    const saved = await db.updateDoc(body.docId, (doc) => {
      if (body.clear) doc.instructions = []
      else {
        const list = Array.isArray(doc.instructions) ? doc.instructions : []
        const i = Number(body.index)
        if (Number.isInteger(i) && i >= 0 && i < list.length) list.splice(i, 1)
        doc.instructions = list
      }
      return doc
    })
    if (!saved) return json({ error: '文档不存在' }, 404)
    return json({ ok: true, count: saved.instructions.length, instructions: saved.instructions })
  }

  if (p === '/api/instruction' && method === 'POST') {
    const body = await bodyJson(init)
    const doc = await db.getDoc(body.docId)
    if (!doc) return json({ error: '文档不存在' }, 404)
    const text = safeSlice(String(body.text || '').trim(), 0, 500)
    if (!text) return json({ error: '指令不能为空' }, 400)
    if (/^(清除|清空).*指令$/.test(text)) {
      const saved = await db.updateDoc(body.docId, (latest) => {
        latest.instructions = []
        return latest
      })
      if (!saved) return json({ error: '文档不存在' }, 404)
      return json({ ok: true, count: 0, reply: '已清除所有指令' })
    }
    const cfg = readConfig()
    if (!cfg.apiKey) return json({ error: '未配置 API Key' }, 400)
    let reply = ''
    try {
      const s = await chat(
        [
          { role: 'system', content: '你是「文档树」的指令接收器。用户会给出关于后续回答方式的指令。只回复一句简短确认（不超过 20 字），不要解释、不要重复指令。' },
          { role: 'user', content: text }
        ],
        { maxTokens: 60 }
      )
      reply = safeSlice(String(s || '').trim(), 0, 60)
    } catch {}
    const saved = await db.updateDoc(body.docId, (latest) => {
      latest.instructions = [...(latest.instructions || []), text].slice(-20)
      return latest
    })
    if (!saved) return json({ error: '文档不存在' }, 404)
    return json({ ok: true, count: saved.instructions.length, reply })
  }

  if (p === '/api/ask/resume' && method === 'POST') {
    const body = await bodyJson(init)
    const doc = await db.getDoc(body.docId)
    if (!doc) return json({ error: '文档不存在' }, 404)
    const cfg = readConfig()
    if (!cfg.apiKey) return json({ error: '未配置 API Key' }, 400)
    const group = groupOfDoc(doc.id)
    let docs = [doc]
    if (group) docs = (await Promise.all(group.docIds.map((id) => db.getDoc(id)))).filter(Boolean)
    const knowledgeDocs = await knowledgeDocsFor(docs)
    const toolDocs = [...docs, ...knowledgeDocs]
    const knowledgeIds = contextKnowledgeIds(docs)
    if (knowledgeIds.length) ensureMobileOcr(knowledgeIds).catch(() => {})
    const tree = await docTree(body.docId)
    const node = tree.nodes[body.nodeId]
    if (!node) return json({ error: '这条回答不存在' }, 404)

    const allowPageImage = pageImagesAllowed(cfg)
    const imageState = { imagesLeft: MAX_PAGE_IMAGES }
    let resumeImage = null
    if (!node.hadImage && (doc.kind === 'pdf' || doc.kind === 'image') && wantPageImage(cfg, 'ask')) {
      try {
        resumeImage = await pageImageForDoc(doc, node.anchor?.page || 1)
      } catch {}
      if (resumeImage) imageState.imagesLeft--
    }
    const messages = buildAskMessages({ docs, tree, node, image: resumeImage, allowPageImage, knowledgeDocs })
    messages.push({ role: 'assistant', content: node.answer || '（还没有任何内容）' })
    messages.push({ role: 'user', content: '（上面的回答被中断了。请从断点处继续写，不要重复已有内容，也不要重新开头。）' })

    return sseResponse(async (send) => {
      send({ type: 'meta', node })
      try {
        const usage = await streamChatWithTools(
          messages,
          (d) => {
            node.answer += d
            send({ type: 'delta', text: d })
          },
          {
            model: resumeImage ? cfg.visionModel || node.model || cfg.model : node.model || cfg.model,
            provider: resumeImage
              ? { baseUrl: cfg.visionBaseUrl || cfg.baseUrl, apiKey: cfg.visionApiKey || cfg.apiKey, format: cfg.visionFormat || cfg.apiFormat }
              : null,
            specs: toolSpecsForCfg(cfg, false),
            exec: (name, args) => execWithPageImage(toolDocs, doc.id, name, args, cfg, imageState),
            onTool: (t2) => send({ type: 'tool', name: t2.name, args: t2.args }),
            onReasoning: (t2) => {
              node.reasoning = (node.reasoning || '') + t2
              send({ type: 'reasoning', text: t2 })
            }
          }
        )
        if (usage) {
          appendUsage(node, usage, { docId: doc.id })
          send({ type: 'usage', usage: node.usage })
        }
        delete node.stopped
      } catch (e) {
        node.stopped = true
        send({ type: 'stopped' })
      }
      if (node.reasoning) node.reasoning = safeSlice(node.reasoning, 0, 6000)
      delete node.status
      await withTreeWriteLock(() =>
        db.updateTree(treeKeyForDoc(body.docId), (latest) => {
          const cur = latest.nodes[node.id]
          if (!cur) return null
          applyTaskNodeFields(cur, node)
          Object.assign(node, cur)
          return latest
        })
      )
      send({ type: 'done', node })
    })
  }

  if (p === '/api/ask' && method === 'POST') return handleAsk(init)

  if (p === '/api/highlights' && method === 'POST') {
    const body = await bodyJson(init)
    let count = 0
    const saved = await db.updateDoc(body.docId, (doc) => {
      doc.highlights = Array.isArray(body.highlights) ? body.highlights.slice(0, 3000) : []
      count = doc.highlights.length
      return doc
    })
    if (!saved) return json({ error: '文档不存在' }, 404)
    return json({ ok: true, count })
  }

  if (p === '/api/node/delete' && method === 'POST') {
    const { docId, nodeId } = await bodyJson(init)
    let removed = []
    await withTreeWriteLock(() =>
      db.updateTree(treeKeyForDoc(docId), (tree) => {
        const kill = new Set([nodeId])
        let grew = true
        while (grew) {
          grew = false
          for (const n of Object.values(tree.nodes)) {
            if (n.parentId && kill.has(n.parentId) && !kill.has(n.id)) {
              kill.add(n.id)
              grew = true
            }
          }
        }
        for (const id of kill) delete tree.nodes[id]
        removed = [...kill]
        return tree
      })
    )
    return json({ removed })
  }

  {
    const m = p.match(/^\/api\/export\/([0-9a-f]+)$/)
    if (m && method === 'GET') {
      const doc = await db.getDoc(m[1])
      if (!doc) return json({ error: '文档不存在' }, 404)
      const md = treeToMarkdown(doc, await docTree(m[1]))
      return new Response(md, { headers: { 'content-type': 'text/markdown; charset=utf-8' } })
    }
  }

  return json({ error: 'not found' }, 404)
}

export function installFetchShim() {
  if (window.__DT_SHIM) return
  window.__DT_SHIM = true
  const orig = window.fetch.bind(window)
  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : input?.url || ''
    try {
      if (url.startsWith('/api/')) return handleApi(url, init)
    } catch (e) {
      return Promise.reject(e)
    }
    return orig(input, init)
  }
}

export async function downloadExport(docId) {
  const doc = await db.getDoc(docId)
  if (!doc) return
  const md = treeToMarkdown(doc, await docTree(docId))
  const name = `${doc.title}-追问树.md`
  if (window.DocTreeAndroid && window.DocTreeAndroid.saveText) {
    window.DocTreeAndroid.saveText(name, md)
    return
  }
  const blobUrl = URL.createObjectURL(new Blob([md], { type: 'text/markdown' }))
  // iOS Safari 对 blob 的 download 支持不稳，直接新开一页让用户「存储到文件」
  const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  if (isIOS) {
    const w = window.open(blobUrl, '_blank')
    if (!w) location.href = blobUrl
    return
  }
  const a = document.createElement('a')
  a.href = blobUrl
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}
