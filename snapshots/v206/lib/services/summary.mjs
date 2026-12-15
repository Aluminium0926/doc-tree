// 后台摘要：网络请求在锁外，写回时重新读取最新文档，只更新 summary。
// 导入与首次提问共享同一个进行中的任务；失败后释放，允许下次重试。
import * as store from '../store.mjs'
import * as llm from '../llm.mjs'
import { buildSummaryMessages } from '../context.mjs'

const inFlight = new Map()

async function runSummary(docId) {
  const doc = await store.getDoc(docId)
  if (!doc || doc.kind === 'image' || String(doc.summary || '').trim()) return null
  if (!llm.readConfig().apiKey) return null
  const sourceHash = String(doc.hash || '')
  let raw = ''
  try {
    raw = await llm.chat(buildSummaryMessages(doc), { maxTokens: 700, effort: 'low' })
  } catch (e) {
    console.warn('[summary] failed:', e?.message || e)
    return null
  }
  const summary = String(raw || '').trim()
  if (!summary) return null
  // 网络请求期间文档可能已被删除、换文件，或已有摘要；只改仍匹配的文档的摘要字段。
  return store.updateDoc(docId, (latest) => {
    if (!latest || latest.kind === 'image') return null
    if (String(latest.hash || '') !== sourceHash) return null
    if (String(latest.summary || '').trim()) return null
    latest.summary = summary
    return latest
  })
}

export function ensureSummary(docId) {
  if (inFlight.has(docId)) return inFlight.get(docId)
  const p = runSummary(docId)
    .catch((e) => {
      console.warn('[summary] failed:', e?.message || e)
      return null
    })
    .finally(() => {
      if (inFlight.get(docId) === p) inFlight.delete(docId)
    })
  inFlight.set(docId, p)
  return p
}
