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

  // 1) 先只读：命中最新版就直接返回，不调模型
  const tree = await store.getTree(docId)
  const node = tree.nodes?.[nodeId]
  if (!node) return json(res, 404, { error: '节点不存在' })
  const fresh = node.short && node.shortV === SHORT_VERSION
  if (fresh && !body.force) return json(res, 200, { short: node.short, cached: true })

  // 2) 生成（不持锁，避免串行等待模型）
  let short = ''
  try {
    short = await summarizeQuestion(node.question, node.anchor?.quote, node.answer)
  } catch (e) {
    return json(res, 200, { short: '', error: '标题生成失败' })
  }

  // 3) 写回：走串行化的 updateTree，避免并发补标题时互相覆盖（shortV 丢失）
  let written = ''
  if (short) {
    await store.updateTree(docId, (t) => {
      const n = t.nodes?.[nodeId]
      if (!n) return null
      // 期间别的请求可能已经写好了更好的，就别覆盖
      if (n.short && n.shortV === SHORT_VERSION) {
        written = n.short
        return null
      }
      n.short = short
      n.shortV = SHORT_VERSION
      written = short
      return t
    })
  }
  json(res, 200, { short: written || short })
}
