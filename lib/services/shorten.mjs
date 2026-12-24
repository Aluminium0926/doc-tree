/* 给追问节点生成一个短标题：单独一次小模型调用，不进对话、不带对话历史。
 * 只用于树视图里显示「这次提问的核心知识点」。
 *
 * v182：标题质量。只用问题往往得到「讲解本页内容」这种空话，
 * 所以把「引用文本 + 回答开头」也作为上下文，并要求输出名词性知识点；
 * 命中黑名单（请求解释、这是什么情况…）会再要一次更具体的。
 */
import { chat } from '../llm.mjs'
import { safeSlice } from '../context.mjs'

const MAX_LEN = 18
const SHORT_VERSION = 2

const SYSTEM = `你是学习笔记的标题生成器。根据"问题"和"回答"，用不超过 16 个字写出这一条的核心知识点。
要求：名词性短语；必须包含具体对象或概念（函数名、字段名、化学物质、公式、术语等）。
好例子：read_csv 路径反转义 / loc 行列索引 / to_datetime 字符转日期 / 光反应与暗反应 / pandas 报错原因
坏例子：讲解本页内容 / 请求解释说明 / 这是什么情况 / 求答案 / 请更详细说明
只输出标题本身：不要引号、不要标点、不要前缀、不要解释。`

const SYSTEM_RETRY = `上一条标题太笼统。重新概括，必须出现具体的对象、函数名、字段名或概念，
不要使用"讲解、解释、说明、答案、分析、总结、详细、请求"这些笼统词。
不超过 16 个字，只输出标题本身。`

// 以这些开头的基本都是空话，不算知识点
const GENERIC_START =
  /^(请求|请|求|本页|这段|这里|这是|这个|该|关于|解释|讲解|说明|分析|总结|答案|完整|更|再|详细|具体)/

export function cleanShort(raw) {
  return safeSlice(
    String(raw || '')
      .replace(/^[\s「『"'“”‘’《【(（]+/, '')
      .replace(/[\s」』"'“”‘’》】)）。，、；：！？.!?:;,]+$/, '')
      .replace(/\s+/g, ' ')
      .trim(),
    0,
    MAX_LEN
  )
}

export function isGenericShort(s) {
  const t = String(s || '').trim()
  return !t || t.length < 3 || GENERIC_START.test(t)
}

function stripAnswer(s) {
  return safeSlice(
    String(s || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/[#>*`_\-|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
    0,
    260
  )
}

function buildMessages(question, quote, answer, retry) {
  const q = safeSlice(String(question || '').trim(), 0, 400)
  const ctx = safeSlice(String(quote || '').trim(), 0, 160)
  const ans = stripAnswer(answer)
  const user = [`问题：${q}`, ctx ? `引用：${ctx}` : '', ans ? `回答开头：${ans}` : '']
    .filter(Boolean)
    .join('\n')
  return [
    { role: 'system', content: retry ? SYSTEM_RETRY : SYSTEM },
    { role: 'user', content: user }
  ]
}

export async function summarizeQuestion(question, quote, answer) {
  const q = String(question || '').trim()
  if (!q) return ''
  let last = ''
  for (const retry of [false, true]) {
    const messages = buildMessages(q, quote, answer, retry)
    // 推理模型会把 token 先花在 reasoning 上：400 起步，空就放宽到 1200
    for (const maxTokens of [400, 1200]) {
      let out = ''
      try {
        out = await chat(messages, { maxTokens, temperature: 0 })
      } catch {
        out = ''
      }
      const short = cleanShort(out)
      if (!short) continue
      last = short
      if (!isGenericShort(short)) return short
      break // 够具体就收；笼统的进入重试
    }
  }
  return last && !isGenericShort(last) ? last : ''
}

export { SHORT_VERSION }
