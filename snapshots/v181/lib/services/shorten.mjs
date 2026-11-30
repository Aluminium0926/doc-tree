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
  // 注意：deepseek-flash 这类推理模型会把 token 先花在 reasoning 上，
  // max_tokens 给 32 时 content 是空的（finish_reason=length）。
  // 先给 400，仍为空再放宽到 1200，尽量保证有标题。
  let out = ''
  for (const maxTokens of [400, 1200]) {
    out = await chat(messages, { maxTokens, temperature: 0 })
    if (cleanShort(out)) break
  }
  return cleanShort(out)
}
