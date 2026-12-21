// /api/state、/api/usage、/api/flags、/api/config
import * as store from '../store.mjs'
import * as llm from '../llm.mjs'
import { json } from '../http/respond.mjs'
import { collectUsageRecords } from '../usage.mjs'
import { ensureKnowledgeOcr, getOcrStatus } from '../services/ocr.mjs'
import { readJson } from '../http/body.mjs'
import { guardWrite } from '../http/guard.mjs'

export async function state({ res }) {
  const [docs, groups, flags] = await Promise.all([store.listDocs(), store.listGroups(), store.getFlags()])
  const sources = [...new Set(docs.flatMap((d) => Array.isArray(d.knowledge) ? d.knowledge : []))]
  // 打开应用/刷新状态时，若知识库还有未 OCR 的扫描页就自动续跑（已完成的页不会重复处理）。
  if (sources.length) await ensureKnowledgeOcr(sources)
  json(res, 200, { docs, groups, flags, ocr: getOcrStatus(), config: llm.publicConfig(), serverVersion: SERVER_VERSION })
}

let SERVER_VERSION = '0.0.0'
export function setServerVersion(v) {
  SERVER_VERSION = v
}

export async function usage({ res }) {
  const docs = await store.listDocs()
  const groups = await store.listGroups()
  const groupName = new Map(groups.map((g) => [g.id, g.name]))
  const docById = new Map(docs.map((d) => [d.id, d]))
  const seenTrees = new Set()
  const seenEvents = new Map()
  const totals = { input: 0, output: 0, cacheHit: 0, cacheMiss: 0, total: 0, requests: 0, rounds: 0 }
  const dayMap = new Map()
  const docMap = new Map()
  const dayKey = (t) => {
    const d = new Date(t)
    const p = (n) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
  }
  for (const doc of docs) {
    const treeKey = doc.groupId || doc.id
    if (seenTrees.has(treeKey)) continue
    seenTrees.add(treeKey)
    let tree
    try {
      tree = await store.getTree(doc.id)
    } catch {
      continue
    }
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

    // 归属按事件发生时的源文档；如果该文档还在某个组里，则显示为组。
    const owner = docById.get(u.docId) || doc
    const key = owner.groupId || owner.id
    if (!docMap.has(key)) {
      docMap.set(key, {
        title: owner.groupId ? groupName.get(owner.groupId) || owner.title : owner.title || '未知文档',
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
  json(res, 200, {
    totals: { ...totals, hitRate },
    days: [...dayMap.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-14),
    docs: [...docMap.values()].sort((a, b) => b.total - a.total).slice(0, 8)
  })
}

export async function setFlags({ req, res }) {
  guardWrite(req, { json: true })
  const body = await readJson(req)
  const patch = {}
  for (const k of ['welcomeSeen', 'guideSeen']) if (typeof body[k] === 'boolean') patch[k] = body[k]
  json(res, 200, { flags: await store.setFlags(patch) })
}

export async function setConfig({ req, res }) {
  guardWrite(req, { json: true })
  const body = await readJson(req)
  const patch = {}
  for (const k of ['baseUrl', 'model', 'visionModel', 'visionBaseUrl', 'apiFormat', 'visionFormat', 'pageImage']) {
    if (typeof body[k] === 'string' && body[k].trim()) patch[k] = body[k].trim()
  }
  if (typeof body.apiKey === 'string' && body.apiKey.trim()) patch.apiKey = body.apiKey.trim()
  if (typeof body.visionApiKey === 'string' && body.visionApiKey.trim()) patch.visionApiKey = body.visionApiKey.trim()
  if (body.visionApiKey === '') patch.visionApiKey = ''
  if (typeof body.knowledgeOcr === 'boolean') patch.knowledgeOcr = body.knowledgeOcr
  if (typeof body.visionModel === 'string') patch.visionModel = body.visionModel.trim()
  if (body.visionBaseUrl === '') patch.visionBaseUrl = ''
  if (['low', 'high', 'max'].includes(body.effort)) patch.effort = body.effort
  llm.writeConfig(patch)
  json(res, 200, { config: llm.publicConfig() })
}
