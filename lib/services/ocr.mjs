// 知识库 OCR：对无文字层的扫描 PDF 页 / 图片页调用视觉模型，写回页面文字。
// 只处理知识库文件，后台串行执行；状态通过 /api/state 暴露给弹层显示。
import * as store from '../store.mjs'
import * as llm from '../llm.mjs'
import { renderPageImage } from '../render.mjs'

const OCR_MIN_CHARS = 20
const tasks = new Map()
let queue = Promise.resolve()

function needsOcr(doc, page) {
  if (!page || page.ocr) return false
  if (doc.kind === 'image' && doc.ocr && String(page.text || '').trim()) return false
  if (doc.kind !== 'pdf' && doc.kind !== 'image') return false
  if (doc.kind === 'image' && page.no !== 1) return false
  return String(page.text || '').trim().length < OCR_MIN_CHARS
}

// 同一来源可被多个目标引用。已知引用失效后再查找另一目标。
async function stillReferenced(task) {
  if (llm.readConfig().knowledgeOcr === false) return false
  if (task.owner) {
    const owner = await store.getDoc(task.owner)
    if (owner?.knowledge?.includes(task.docId)) return true
  }
  const owner = (await store.listDocs()).find(d => d.knowledge?.includes(task.docId))
  task.owner = owner?.id
  return Boolean(owner)
}

async function runTask(task) {
  try {
    const doc = await store.getDoc(task.docId)
    if (!doc) {
      tasks.delete(task.docId)
      return
    }
    task.title = doc.title
    const pages = (doc.pages || []).filter((p) => needsOcr(doc, p))
    if (!pages.length) {
      tasks.delete(task.docId)
      return
    }
    task.total = pages.length
    task.status = 'running'
    task.updatedAt = Date.now()
    for (const page of pages) {
      if (!await stillReferenced(task)) return tasks.delete(task.docId)
      task.current = page.no
      const img = await renderPageImage(doc, page.no)
      if (!img) throw new Error(`第 ${page.no} 页无法渲染`)
      if (!await stillReferenced(task)) return tasks.delete(task.docId)
      const text = await llm.ocrImage(img)
      if (!await stillReferenced(task)) return tasks.delete(task.docId)
      const saved = await store.updateDoc(task.docId, (latest) => {
        if (!latest) return null
        const p = (latest.pages || []).find((x) => x.no === page.no)
        if (latest.hash !== doc.hash || !needsOcr(latest, p) || p.text !== page.text) return null
        if (text) p.text = text
        p.ocr = true
        p.ocrAt = Date.now()
        if (!text) p.ocrEmpty = true
        return latest
      })
      if (!saved) {
        tasks.delete(task.docId)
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
    // 完成后短暂保留给界面显示；之后再加入/提问会重新检查，已 OCR 页不会重复处理。
    const timer = setTimeout(() => {
      if (tasks.get(task.docId) === task) tasks.delete(task.docId)
    }, 60_000)
    timer.unref?.()
  }
}

export async function ensureKnowledgeOcr(docIds) {
  if (llm.readConfig().knowledgeOcr === false) return getOcrStatus()
  for (const id of Array.isArray(docIds) ? docIds : []) {
    if (!id || tasks.has(id)) continue
    const doc = await store.getDoc(id).catch(() => null)
    if (!doc || tasks.has(id)) continue
    if (!(doc.pages || []).some((p) => needsOcr(doc, p))) continue
    const task = { docId: id, title: doc.title || '', total: 0, done: 0, current: 0, status: 'queued', error: '', updatedAt: Date.now() }
    tasks.set(id, task)
    queue = queue.then(() => runTask(task)).catch(() => {})
  }
  return getOcrStatus()
}

export function getOcrStatus() {
  return [...tasks.values()].map((t) => ({
    docId: t.docId,
    title: t.title,
    status: t.status,
    done: t.done,
    total: t.total,
    current: t.current,
    error: t.error
  }))
}
