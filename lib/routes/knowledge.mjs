// 知识库：为当前文档/组勾选其他文档作为参考资料；只引用 id，不合并提问树
import * as store from '../store.mjs'
import { json } from '../http/respond.mjs'
import { readJson } from '../http/body.mjs'
import { guardWrite } from '../http/guard.mjs'
import { assertDocId } from '../ids.mjs'
import { ensureKnowledgeOcr } from '../services/ocr.mjs'

function idsOf(v) {
  return Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, 500) : []
}

export async function setKnowledge({ req, res }) {
  guardWrite(req, { json: true })
  const body = await readJson(req)
  const docId = assertDocId(body.docId)
  const result = await store.setKnowledge(docId, idsOf(body.docIds))
  if (!result) return json(res, 404, { error: '文档不存在' })
  const ocr = await ensureKnowledgeOcr(result.knowledge)
  json(res, 200, { ok: true, docIds: result.targetIds, knowledge: result.knowledge, ocr })
}

export async function removeKnowledge({ req, res }) {
  guardWrite(req, { json: true })
  const body = await readJson(req)
  const docId = assertDocId(body.docId)
  let result
  if (body.clear) result = await store.clearKnowledge(docId)
  else {
    const id = assertDocId(body.id)
    result = await store.removeKnowledgeSource(docId, id)
  }
  if (!result) return json(res, 404, { error: '文档不存在' })
  json(res, 200, { ok: true, docIds: result.targetIds, knowledge: result.knowledge })
}
