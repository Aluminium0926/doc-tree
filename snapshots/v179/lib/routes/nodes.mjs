// 追问节点的小标题（树视图用）
import * as store from '../store.mjs'
import { json } from '../http/respond.mjs'
import { readJson } from '../http/body.mjs'
import { guardWrite } from '../http/guard.mjs'
import { assertDocId } from '../ids.mjs'
import { summarizeQuestion } from '../services/shorten.mjs'

export async function shortenNode({ req, res }) {
  guardWrite(req, { json: true })
  const body = await readJson(req)
  const docId = assertDocId(body.docId)
  const nodeId = String(body.nodeId || '').slice(0, 40)
  const tree = await store.getTree(docId)
  const node = tree.nodes?.[nodeId]
  if (!node) return json(res, 404, { error: '节点不存在' })
  if (node.short) return json(res, 200, { short: node.short, cached: true })
  let short = ''
  try {
    short = await summarizeQuestion(node.question, node.anchor?.quote)
  } catch (e) {
    return json(res, 200, { short: '', error: '标题生成失败' })
  }
  if (short) {
    node.short = short
    await store.saveTree(docId, tree)
  }
  json(res, 200, { short })
}
