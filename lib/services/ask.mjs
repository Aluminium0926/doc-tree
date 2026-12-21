// 提问 / 续写共用管线。
// 之前 handleAsk 和 handleResume 是两份复制粘贴，续写那份引用了不存在的 webSearch/addSources，
// 导致「继续」100% 报错。v153 起两条路由只走这一个函数。
import crypto from 'node:crypto'
import * as store from '../store.mjs'
import * as llm from '../llm.mjs'
import { buildAskMessages, execTool } from '../context.mjs'
import { webToolSpecs, searchWeb, fetchWeb } from '../websearch.mjs'
import { renderPageImage } from '../render.mjs'
import { ensureSummary } from './summary.mjs'
import { ensureKnowledgeOcr } from './ocr.mjs'
import { appendUsage } from '../usage.mjs'
import { json, openSSE } from '../http/respond.mjs'
import { assertDocId, BadRequest, NotFound } from '../ids.mjs'

const IDLE_TIMEOUT_MS = 90_000 // 多久没有任何增量就判定卡死
const TOTAL_TIMEOUT_MS = 10 * 60_000 // 单次回答的硬上限
const MAX_PAGE_IMAGES = 3 // 一次回答里最多附带几张页图（成本控制）

export function needWeb(cfg, body) {
  const web = Boolean(body?.web)
  if (web && !/deepseek\.com/i.test(String(cfg.baseUrl || ''))) {
    throw new BadRequest('联网搜索仅支持 DeepSeek 官方接口（把 Base URL 改回 api.deepseek.com）')
  }
  return web
}

// 前端随问题附上的图片（粘贴/框选）：只接受图片 dataURL，且限制大小（body 上限 2MB）
const IMAGE_DATA_URL = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/
const MAX_IMAGE_CHARS = 1_800_000

export function sanitizeImage(v) {
  if (typeof v !== 'string') return null
  const s = v.trim()
  if (!s || s.length > MAX_IMAGE_CHARS) return null
  if (!IMAGE_DATA_URL.test(s.replace(/\s+/g, ''))) return null
  return s.replace(/\s+/g, '')
}

// 页图策略统一入口：
// never = 所有路径都不附（连显式取图工具也移除/拒绝）；
// auto = 首问附当前页，读页工具只在文字层缺失时补图；
// always = 只要能够渲染就附。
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

async function loadGroupDocs(doc) {
  const group = await store.groupOfDoc(doc.id)
  if (!group) return [doc]
  const list = await Promise.all((group.docIds || []).map((id) => store.getDoc(id).catch(() => null)))
  return list.filter(Boolean)
}

export async function runAsk(ctx, { resume = false } = {}) {
  const { res, body } = ctx
  const cfg = llm.readConfig()
  const allowPageImage = pageImagesAllowed(cfg)
  if (!cfg.apiKey) return json(res, 400, { error: '未配置 API Key' })

  const docId = assertDocId(body.docId)
  const doc = await store.getDoc(docId)
  if (!doc) return json(res, 404, { error: '文档不存在' })

  const docs = await loadGroupDocs(doc)
  const knowledgeIds = [...new Set(docs.flatMap((d) => (Array.isArray(d.knowledge) ? d.knowledge : [])))]
    .filter((id) => !docs.some((d) => d.id === id))
  if (knowledgeIds.length) ensureKnowledgeOcr(knowledgeIds).catch(() => {})
  const knowledgeDocs = (
    await Promise.all(knowledgeIds.map((id) => store.getDoc(id).catch(() => null)))
  ).filter(Boolean).filter((k) => !docs.some((d) => d.id === k.id))
  const toolDocs = [...docs, ...knowledgeDocs]
  let tree

  let node
  let imagesLeft = MAX_PAGE_IMAGES
  let pageImage = null
  // 前端粘贴/框选随问题附上的图片优先于服务端渲染的页图
  const attached = sanitizeImage(body.image)
  let webSearch = false

  if (resume) {
    tree = await store.getTree(doc.id)
    node = tree.nodes[body.nodeId]
    if (!node) return json(res, 404, { error: '这条回答不存在' })
    node.status = 'streaming'
    delete node.stopped
    delete node.error
    if (!node.hadImage && (doc.kind === 'pdf' || doc.kind === 'image') && wantPageImage(cfg, 'ask')) {
      pageImage = await renderPageImage(doc, node.anchor?.page || 1).catch(() => null)
      if (pageImage) imagesLeft--
    }
  } else {
    webSearch = needWeb(cfg, body)
    const anchor = body.anchor || { kind: 'doc', page: 1, quote: '' }
    const pageNo = anchor.page || 1
    if (attached) {
      pageImage = attached
      imagesLeft--
    } else if ((doc.kind === 'pdf' || doc.kind === 'image') && wantPageImage(cfg, 'ask')) {
      pageImage = await renderPageImage(doc, pageNo).catch((e) => {
        console.warn('[render]', e && e.message)
        return null
      })
      if (pageImage) imagesLeft--
    }
    node = {
      id: crypto.randomBytes(6).toString('hex'),
      docId: doc.id,
      parentId: body.parentId || null,
      anchor,
      question: String(body.question || '请讲解这段内容').slice(0, 2000),
      answer: '',
      model: pageImage ? cfg.visionModel || cfg.model : cfg.model,
      status: 'streaming',
      createdAt: Date.now()
    }
    if (attached) node.hadImage = true
    // 先落盘，模型请求期间不持有队列。
    tree = await store.updateTree(doc.id, (latest) => {
      latest.nodes[node.id] = node
      return latest
    })
  }

  // 摘要缺失时自愈（导入时服务被重启会留下没摘要的文档）；与导入摘要共享任务。
  if (!doc.summary) ensureSummary(doc.id)

  const sse = openSSE(res)
  sse({ type: 'meta', node })

  const ac = new AbortController()
  let abortReason = ''
  let idleTimer = null
  const armIdle = () => {
    clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      abortReason = 'idle'
      try { ac.abort() } catch {}
    }, IDLE_TIMEOUT_MS)
  }
  const hardTimer = setTimeout(() => {
    abortReason = abortReason || 'total'
    try { ac.abort() } catch {}
  }, TOTAL_TIMEOUT_MS)
  armIdle()
  const onClose = () => {
    abortReason = abortReason || 'client'
    try { ac.abort() } catch {}
  }
  // 只监听 res：req 的 close 在 body 读完时就会触发，会把正常请求误判成断开
  res.on('close', onClose)

  const addSources = (list) => {
    const seen = new Set((node.sources || []).map((x) => x.url))
    let added = false
    for (const a of Array.isArray(list) ? list : []) {
      const c = a.url_citation || a
      if (!c.url || seen.has(c.url)) continue
      seen.add(c.url)
      ;(node.sources ||= []).push({ url: c.url, title: c.title || c.url })
      added = true
    }
    if (added) sse({ type: 'web-sources', sources: node.sources })
  }

  const onDelta = (d) => {
    if (!d) return
    armIdle()
    node.answer = (node.answer || '') + d
    sse({ type: 'delta', text: d })
  }
  const onReasoning = (t) => {
    if (!t) return
    armIdle()
    node.reasoning = (node.reasoning || '') + t
    sse({ type: 'reasoning', text: t })
  }

  const exec = async (name, args) => {
    armIdle()
    if (name === 'web_search' && webSearch) {
      sse({ type: 'web', status: 'searching' })
      const r = await searchWeb(cfg, args)
      addSources(r.sources)
      return JSON.stringify({ results: r.results })
    }
    if (name === 'web_fetch' && webSearch) {
      sse({ type: 'web', status: 'reading' })
      const r = await fetchWeb(cfg, args)
      addSources(r.sources)
      return JSON.stringify({ title: r.title, url: r.url, content: r.content })
    }
    const pickTarget = () => {
      let t = toolDocs.find((d) => d.id === doc.id) || toolDocs[0]
      if (args?.doc) {
        const q = String(args.doc).toLowerCase()
        t = toolDocs.find((d) => (d.title || '').toLowerCase().includes(q)) || t
      }
      return t
    }
    const canImage = (t) => t && (t.kind === 'pdf' || t.kind === 'image')

    // 显式取图工具：策略禁用时即使收到旧会话/模拟端点的调用，也只回文本，不渲染、不扣图片额度。
    if (name === 'read_page_image') {
      if (!pageImagesAllowed(cfg)) return '当前设置已禁用页图，不能查看或渲染页面图像；请仅依据可读文字回答。'
      const t = pickTarget()
      const pageNo = Math.max(1, Number(args?.page) || 1)
      if (!canImage(t)) return '这份文档没有可渲染的页面（不是 PDF/图片）'
      if (imagesLeft <= 0) return `本轮已看过 ${MAX_PAGE_IMAGES} 张页图，不能再附截图；请根据已有信息作答。`
      const img = await renderPageImage(t, pageNo).catch(() => null)
      if (!img) return `《${t.title}》第 ${pageNo} 页渲染失败，可能文件损坏`
      imagesLeft--
      return { text: `《${t.title}》第 ${pageNo} 页的截图如下（共 ${(t.pages || []).length} 页）。`, image: img }
    }

    const out = await execTool(toolDocs, doc.id, name, args)
    const t = pickTarget()
    // read_page：这一页几乎没有文字层时补一张截图
    if (name === 'read_page' && args?.page && imagesLeft > 0 && canImage(t)) {
      const page = (t.pages || []).find((p) => p.no === Number(args.page))
      const emptyText = !page || String(page.text || '').trim().length < 120
      if (wantPageImage(cfg, emptyText ? 'empty-text' : 'tool')) {
        const img = await renderPageImage(t, Number(args.page)).catch(() => null)
        if (img) {
          imagesLeft--
          return { text: out, image: img }
        }
      }
    }
    // read_pages：连续几页里凡是没文字层的，自动补截图（最多跟剩余额度）
    if (name === 'read_pages' && imagesLeft > 0 && canImage(t)) {
      const from = Math.max(1, Number(args?.from) || 1)
      const to = Math.min(Number(args?.to) || from, from + 2)
      const imgs = []
      for (let no = from; no <= to && imagesLeft > 0; no++) {
        const page = (t.pages || []).find((p) => p.no === no)
        if (page && String(page.text || '').trim().length >= 120) continue
        if (!wantPageImage(cfg, 'empty-text')) break
        const img = await renderPageImage(t, no).catch(() => null)
        if (!img) continue
        imagesLeft--
        imgs.push(img)
      }
      if (imgs.length) return { text: out || `《${t.title}》第 ${from}–${to} 页没有文字层，截图如下。`, images: imgs }
    }
    return out
  }

  const messages = resume
    ? (() => {
        const m = buildAskMessages({ doc, docs, tree, node, image: pageImage, allowPageImage, knowledgeDocs })
        m.push({ role: 'assistant', content: node.answer || '（还没有任何内容）' })
        m.push({ role: 'user', content: '（上面的回答被中断了。请从断点处继续写，不要重复已有内容，也不要重新开头；必要时调用工具补读原文。）' })
        return m
      })()
    : buildAskMessages({ doc, docs, tree, node, image: pageImage, webSearch, allowPageImage, knowledgeDocs })

  const provider = pageImage
    ? { baseUrl: cfg.visionBaseUrl || cfg.baseUrl, apiKey: cfg.visionApiKey || cfg.apiKey, format: cfg.visionFormat || cfg.apiFormat }
    : null

  try {
    const usage = await llm.streamChatWithTools(messages, onDelta, {
      signal: ac.signal,
      model: pageImage ? cfg.visionModel || node.model || cfg.model : node.model || cfg.model,
      provider,
      extraTools: webSearch ? webToolSpecs() : [],
      allowPageImage,
      exec,
      onTool: (t) => {
        armIdle()
        sse({ type: 'tool', name: t.name, args: t.args })
      },
      onReasoning
    })
    if (usage) {
      appendUsage(node, usage, { docId: doc.id })
      sse({ type: 'usage', usage: node.usage })
    }
    if (node.sources?.length) {
      const seen = new Set()
      const uniq = node.sources.filter((x) => (seen.has(x.url) ? false : (seen.add(x.url), true)))
      const extra = '\n\n---\n**来源**\n' + uniq.map((x) => `- [${x.title || x.url}](${x.url})`).join('\n')
      node.answer += extra
      sse({ type: 'delta', text: extra })
    }
    node.status = 'done'
    delete node.stopped
  } catch (e) {
    if (abortReason === 'idle') {
      node.status = 'error'
      node.error = `模型超过 ${Math.round(IDLE_TIMEOUT_MS / 1000)} 秒没有输出，已中止`
      sse({ type: 'error', message: node.error })
    } else if (abortReason === 'total') {
      node.status = 'error'
      node.error = '单次回答超过 10 分钟，已中止'
      sse({ type: 'error', message: node.error })
    } else if (abortReason === 'client' || ac.signal.aborted || e?.name === 'AbortError') {
      node.status = 'stopped'
      node.stopped = true
      sse({ type: 'stopped' })
    } else {
      node.status = 'error'
      node.error = String(e?.message || e)
      sse({ type: 'error', message: node.error })
    }
  } finally {
    clearTimeout(hardTimer)
    clearTimeout(idleTimer)
    sse.close()
    res.off('close', onClose)
  }

  // 以前存盘时把思考过程截到 6000 字，用户看到"思考过程 · 6000 字"以为模型只想了一半。
  // 放宽到 10 万字（正常远达不到），确实超长时才截断并注明。
  const REASONING_MAX = 100000
  if (node.reasoning && node.reasoning.length > REASONING_MAX) {
    node.reasoning = node.reasoning.slice(0, REASONING_MAX) + '\n…（思考过程过长，已截断）'
  }
  // 推理模型可能把输出预算全烧在思考里，最终正文为空：给个可读提示，别让卡片空白
  if (!String(node.answer || '').trim() && !node.error) {
    node.answer = '（模型只输出了思考过程，没有给出正文。可以重试，或把问题拆小一点。）'
    node.error = '模型没有返回正文，请重试'
    sse({ type: 'error', message: node.error })
  }
  delete node.status
  try {
    // 只更新回答拥有的字段，保留并发生成的标题和其它节点。
    await store.updateTree(doc.id, (latest) => {
      const current = latest.nodes[node.id]
      if (!current) return null // 流式输出期间已被删除
      for (const key of ['answer', 'reasoning', 'sources', 'usage', 'usageEvents', 'status', 'stopped', 'error']) {
        if (Object.hasOwn(node, key)) current[key] = node[key]
        else delete current[key]
      }
      node = current // done 事件也带上最新的 short / shortV
      return latest
    })
  } catch (e) {
    sse({ type: 'error', message: '保存失败：' + (e?.message || e) })
  }
  sse({ type: 'done', node })
  try {
    res.end()
  } catch {}
}
