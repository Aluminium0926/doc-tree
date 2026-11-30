// 追问节点的小标题（树视图用）
import * as store from '../store.mjs'
import { json } from '../http/respond.mjs'
import { readJson } from '../http/body.mjs'
import { guardWrite } from '../http/guard.mjs'
import { assertDocId } from '../ids.mjs'
import { summarizeQuestion, SHORT_VERSION } from '../services/shorten.mjs'

export async function shortenNode({ req, res }) {
  guardWrite(req, { json: true })
  const body = await readJson(req)
  const docId = assertDocId(body.docId)
  const nodeId = String(body.nodeId || '').slice(0, 40)
  const tree = await store.getTree(docId)
  const node = tree.nodes?.[nodeId]
  if (!node) return json(res, 404, { error: '节点不存在' })

  // 旧版标题（v181 之前、或开始要求"知识点"之前的）要重新生成
  const fresh = node.short && node.shortV === SHORT_VERSION
  if (fresh && !body.force) return json(res, 200, { short: node.short, cached: true })

  let short = ''
  try {
    short = await summarizeQuestion(node.question, node.anchor?.quote, node.answer)
  } catch (e) {
    return json(res, 200, { short: '', error: '标题生成失败' })
  }
  if (short) {
    node.short = short
    node.shortV = SHORT_VERSION
    await store.saveTree(docId, tree)
  }
  json(res, 200, { short })
}
