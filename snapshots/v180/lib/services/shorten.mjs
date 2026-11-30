/* 给追问节点生成一个短标题：单独一次小模型调用，不进对话、不带上下文。
 * 只用于树视图里显示「这次提问的核心」。
 */
import { chat } from '../llm.mjs'

const MAX_LEN = 14

const SYSTEM = `你是标题生成器。根据用户的问题，概括出不超过 12 个字的短语，作为这个追问的标题。
只输出短语本身：不要引号、不要标点、不要解释、不要「总结：」之类的前缀。`

export function cleanShort(raw) {
  return String(raw || '')
    .replace(/^[\s「『"'“”‘’《【(（]+/, '')
    .replace(/[\s」』"'“”‘’》】)）。，、；：！？.!?:;,]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_LEN)
}

export async function summarizeQuestion(question, quote) {
  const q = String(question || '').trim().slice(0, 400)
  if (!q) return ''
  const ctx = String(quote || '').trim().slice(0, 120)
  const messages = [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: ctx ? `问题：${q}\n引用：${ctx}` : `问题：${q}` }
  ]
  const out = await chat(messages, { maxTokens: 32, temperature: 0 })
  return cleanShort(out)
}
