// v204 缺陷回归（页图策略 / Anthropic 图片 / 推理档位）
// 用法：node scripts/test-v204-model.mjs
import fsp from 'node:fs/promises'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'

const DATA = await mkdtemp(join(tmpdir(), 'doctree-v204-model-'))
process.env.DOCTREE_DATA = DATA

const store = await import('../lib/store.mjs')
const llm = await import('../lib/llm.mjs')
const { runAsk } = await import('../lib/services/ask.mjs')
const { ensureSummary } = await import('../lib/services/summary.mjs')
const { summarizeQuestion } = await import('../lib/services/shorten.mjs')

let pass = 0
const fails = []
function ok(name, cond, extra = '') {
  if (cond) {
    pass++
    console.log('  ok   ' + name)
  } else {
    fails.push(name + (extra ? ' → ' + extra : ''))
    console.log('  FAIL ' + name + (extra ? ' → ' + extra : ''))
  }
}

const BASE_CFG = {
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: 'sk-test',
  model: 'mock',
  apiFormat: 'openai',
  visionModel: 'mock',
  visionBaseUrl: '',
  visionFormat: 'openai',
  visionApiKey: '',
  effort: 'high',
  temperature: 0.3,
  pageImage: 'never'
}
async function setCfg(patch = {}) {
  await writeFile(join(DATA, 'config.json'), JSON.stringify({ ...BASE_CFG, ...patch }))
}

async function saveDoc(id, title, extra = {}) {
  return store.saveDoc({
    id,
    title,
    kind: 'txt',
    ext: '.txt',
    pages: [{ no: 1, text: '正文' }],
    summary: '已有摘要',
    hash: 'h-' + id,
    hidden: false,
    bytes: 10,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...extra
  })
}

async function askRun(body, { resume = false } = {}) {
  const chunks = []
  const req = Readable.from([Buffer.from(JSON.stringify(body))])
  req.headers = { 'content-type': 'application/json', 'x-doctree-client': 'v204-test' }
  const res = new Writable({
    write(chunk, enc, cb) {
      chunks.push(chunk)
      cb()
    }
  })
  res.writeHead = (code) => {
    res.statusCode = code
  }
  res.flushHeaders = () => {}
  await runAsk({ req, res, body }, { resume })
  const text = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8')
  const events = text
    .split('\n')
    .filter((s) => s.startsWith('data: '))
    .map((s) => {
      try {
        return JSON.parse(s.slice(6))
      } catch {
        return null
      }
    })
    .filter(Boolean)
  return { status: res.statusCode || 200, text, events }
}

function openaiSse(text, { toolCall = null } = {}) {
  const chunks = []
  if (toolCall) {
    chunks.push({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: toolCall }] } }] })
    chunks.push({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
  } else {
    chunks.push({ choices: [{ delta: { content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })
  }
  return new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' }
  })
}

function anthropicSse(text) {
  const lines = [
    { type: 'message_start', message: { usage: { input_tokens: 12, output_tokens: 0 } } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text } },
    { type: 'message_delta', usage: { output_tokens: 4 }, delta: { stop_reason: 'end_turn' } },
    { type: 'message_stop' }
  ]
  return new Response(lines.map((x) => `data: ${JSON.stringify(x)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' }
  })
}

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const JPEG = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q=='
const pngUrl = 'data:image/png;base64,' + PNG
const jpegUrl = 'data:image/jpeg;base64,' + JPEG

await mkdir(join(DATA, 'docs'), { recursive: true })
await mkdir(join(DATA, 'trees'), { recursive: true })
await mkdir(join(DATA, 'files'), { recursive: true })
await setCfg()
const origFetch = globalThis.fetch

/* ================= 04 页图策略 ================= */
console.log('\n=== 04 pageImage=never 覆盖所有取图路径 ===')
try {
  await setCfg({ pageImage: 'never' })
  for (const tool of ['read_page', 'read_pages', 'read_page_image']) {
    const id = 'c1' + String(tool.length).padStart(2, '0') + tool.charCodeAt(0).toString(16).slice(0, 2)
    const docId = id.padEnd(7, '0').slice(0, 7)
    await saveDoc(docId, '图-' + tool, {
      kind: 'image',
      ext: '.png',
      pages: [{ no: 1, text: '' }],
      summary: '图摘要'
    })
    const bodies = []
    let round = 0
    globalThis.fetch = async (url, opts = {}) => {
      const body = JSON.parse(opts.body || '{}')
      bodies.push(body)
      round++
      if (round === 1) {
        const args = tool === 'read_pages' ? { from: 1, to: 1 } : { page: 1 }
        return openaiSse('', { toolCall: { name: tool, arguments: JSON.stringify(args) } })
      }
      return openaiSse('最终回答')
    }
    const r = await askRun({ docId, question: `测试 ${tool}`, anchor: { kind: 'doc', page: 1, quote: '' } })
    ok(`${tool}：请求完成`, r.status === 200 && r.events.some((e) => e.type === 'done'), r.text.slice(0, 160))
    ok(`${tool}：两轮请求都被捕获`, bodies.length === 2, String(bodies.length))
    const first = bodies[0] || {}
    const toolNames = (first.tools || []).map((t) => t.function?.name || t.name)
    ok(`${tool}：工具列表不声明取图`, !toolNames.includes('read_page_image'), JSON.stringify(toolNames))
    ok(`${tool}：系统提示不含取图工具名`, !String(first.messages?.find((m) => m.role === 'system')?.content || '').includes('read_page_image'))
    ok(`${tool}：每轮都没有图片块/图片字节`, !bodies.some((b) => JSON.stringify(b).includes('image_url') || JSON.stringify(b).includes(PNG)), `bodies=${bodies.length}`)
    if (tool === 'read_page_image') {
      const toolMsg = [...(bodies[1]?.messages || [])].reverse().find((m) => m.role === 'tool')
      ok('显式取图被策略拒绝且未尝试渲染', String(toolMsg?.content || '').includes('已禁用页图') && !String(toolMsg?.content || '').includes('渲染失败'), String(toolMsg?.content || '').slice(0, 120))
    }
  }

  // 用户手工附图独立于页图策略，never 时仍应发送
  {
    const id = 'c1aa001'
    await saveDoc(id, '手工图', { kind: 'txt', pages: [{ no: 1, text: '正文' }] })
    const bodies = []
    globalThis.fetch = async (url, opts = {}) => {
      bodies.push(JSON.parse(opts.body || '{}'))
      return openaiSse('收到截图')
    }
    const r = await askRun({
      docId: id,
      question: '解释截图',
      anchor: { kind: 'doc', page: 1, quote: '' },
      image: pngUrl
    })
    ok('never 下手动截图仍发送', r.status === 200 && JSON.stringify(bodies[0] || {}).includes('image_url') && JSON.stringify(bodies[0] || {}).includes(PNG))
  }

  // auto / always 仍声明取图工具
  for (const mode of ['auto', 'always']) {
    await setCfg({ pageImage: mode })
    const id = mode === 'auto' ? 'c1ab001' : 'c1ab002'
    await saveDoc(id, '模式-' + mode, { summary: '已有' })
    const bodies = []
    globalThis.fetch = async (url, opts = {}) => {
      bodies.push(JSON.parse(opts.body || '{}'))
      return openaiSse('回答')
    }
    await askRun({ docId: id, question: '普通问题', anchor: { kind: 'doc', page: 1, quote: '' } })
    const names = (bodies[0]?.tools || []).map((t) => t.function?.name || t.name)
    ok(`${mode}：仍声明 read_page_image`, names.includes('read_page_image'), JSON.stringify(names))
  }
} catch (e) {
  ok('04 异常：' + (e?.message || e), false, e?.stack)
}
globalThis.fetch = origFetch

/* ================= 05 Anthropic 图片 ================= */
console.log('\n=== 05 Anthropic 首轮保留截图与正文 ===')
try {
  await setCfg({
    baseUrl: 'https://anthropic.example/v1',
    apiFormat: 'anthropic',
    visionFormat: 'anthropic',
    visionBaseUrl: '',
    pageImage: 'never'
  })
  async function askWithImage(docId, image, question) {
    await saveDoc(docId, 'Anthropic-' + docId, { summary: '已有', pages: [{ no: 1, text: '正文' }] })
    const bodies = []
    globalThis.fetch = async (url, opts = {}) => {
      bodies.push(JSON.parse(opts.body || '{}'))
      return anthropicSse('Anthropic 回答')
    }
    const r = await askRun({
      docId,
      question,
      anchor: { kind: 'doc', page: 1, quote: '' },
      image
    })
    return { r, body: bodies[0] }
  }
  {
    const question = 'UNIQUE_PNG_QUESTION_9f3'
    const { body } = await askWithImage('c2aa001', pngUrl, question)
    const user = body?.messages?.find((m) => m.role === 'user')
    const blocks = Array.isArray(user?.content) ? user.content : []
    const imgs = blocks.filter((b) => b.type === 'image')
    const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n')
    ok('PNG：首轮请求恰有一个 image 块', imgs.length === 1, `imgs=${imgs.length}`)
    ok('PNG：media_type 与字节正确', imgs[0]?.source?.media_type === 'image/png' && imgs[0]?.source?.data === PNG)
    ok('PNG：截图说明保留', text.includes('【截图】') && text.includes('页面或框选区域'))
    ok('PNG：问题只出现一次', JSON.stringify(body).split(question).length - 1 === 1, String(JSON.stringify(body).split(question).length - 1))
    const stable = blocks.find((b) => b.type === 'text' && b.cache_control)
    ok('PNG：缓存标记仍在稳定段', Boolean(stable) && stable.text.includes('【文档】') && !stable.text.includes(question))
    ok('PNG：system 仍带缓存标记', body?.system?.[0]?.cache_control?.type === 'ephemeral')
    ok('PNG：块顺序为说明→图片→稳定→动态', blocks[0]?.type === 'text' && blocks[1]?.type === 'image' && blocks[2]?.cache_control && !blocks[3]?.cache_control, JSON.stringify(blocks.map((b) => b.type)))
  }
  {
    const question = 'UNIQUE_JPEG_QUESTION_77'
    const { body } = await askWithImage('c2aa002', jpegUrl, question)
    const blocks = body?.messages?.find((m) => m.role === 'user')?.content || []
    const img = blocks.find((b) => b.type === 'image')
    ok('JPEG：media_type 与字节正确', img?.source?.media_type === 'image/jpeg' && img?.source?.data === JPEG)
    ok('JPEG：问题只出现一次', JSON.stringify(body).split(question).length - 1 === 1)
  }
  {
    // 无图纯文字 Anthropic
    const id = 'c2aa003'
    await saveDoc(id, '纯文字', { summary: '已有' })
    const bodies = []
    globalThis.fetch = async (url, opts = {}) => {
      bodies.push(JSON.parse(opts.body || '{}'))
      return anthropicSse('回答')
    }
    const q = 'UNIQUE_TEXT_ONLY_Q'
    await askRun({ docId: id, question: q, anchor: { kind: 'doc', page: 1, quote: '' } })
    const body = bodies[0]
    const blocks = body?.messages?.find((m) => m.role === 'user')?.content || []
    ok('纯文字 Anthropic：无 image 块', !blocks.some((b) => b.type === 'image'))
    ok('纯文字 Anthropic：问题只出现一次', JSON.stringify(body).split(q).length - 1 === 1)
    ok('纯文字 Anthropic：缓存标记仍在', blocks.some((b) => b.cache_control))
  }
  {
    // OpenAI 对照仍正常工作
    await setCfg({ baseUrl: 'https://example.invalid/v1', apiFormat: 'openai', visionFormat: 'openai', pageImage: 'never' })
    const id = 'c2aa004'
    await saveDoc(id, 'OpenAI图', { summary: '已有' })
    const bodies = []
    globalThis.fetch = async (url, opts = {}) => {
      bodies.push(JSON.parse(opts.body || '{}'))
      return openaiSse('回答')
    }
    const q = 'UNIQUE_OPENAI_Q'
    await askRun({ docId: id, question: q, anchor: { kind: 'doc', page: 1, quote: '' }, image: pngUrl })
    const user = bodies[0]?.messages?.find((m) => m.role === 'user' && Array.isArray(m.content))
    ok('OpenAI：截图仍在 image_url 块里', Boolean(user?.content?.some((p) => p.type === 'image_url' && p.image_url?.url === pngUrl)))
    ok('OpenAI：问题只出现一次', JSON.stringify(bodies[0]).split(q).length - 1 === 1)
  }
} catch (e) {
  ok('05 异常：' + (e?.message || e), false, e?.stack)
}
globalThis.fetch = origFetch

/* ================= 08 推理档位 ================= */
console.log('\n=== 08 推理档位读取与透传 ===')
try {
  await setCfg({ effort: 'max', baseUrl: 'https://api.deepseek.com/v1', apiFormat: 'openai', pageImage: 'never' })
  ok('公开配置返回保存的 max', llm.publicConfig().effort === 'max', JSON.stringify(llm.publicConfig()))

  const chatBodies = []
  globalThis.fetch = async (url, opts = {}) => {
    const body = JSON.parse(opts.body || '{}')
    chatBodies.push(body)
    return Response.json({ choices: [{ message: { content: 'ok' } }] })
  }
  await llm.chat([{ role: 'user', content: 'hi' }], { maxTokens: 20, effort: 'low' })
  await llm.chat([{ role: 'user', content: 'hi' }], { maxTokens: 20 })
  await llm.chat([{ role: 'user', content: 'hi' }], { maxTokens: 20, effort: 'bogus' })
  ok('单次 low 覆盖全局 max', chatBodies[0]?.reasoning_effort === 'low' && chatBodies[0]?.thinking?.type === 'enabled')
  ok('未指定时使用全局 max', chatBodies[1]?.reasoning_effort === 'max')
  ok('非法单次值回退全局 max', chatBodies[2]?.reasoning_effort === 'max')

  await setCfg({ effort: 'not-a-level', baseUrl: 'https://api.deepseek.com/v1', apiFormat: 'openai' })
  ok('非法配置值公开为 high', llm.publicConfig().effort === 'high', JSON.stringify(llm.publicConfig()))
  chatBodies.length = 0
  await llm.chat([{ role: 'user', content: 'hi' }], { maxTokens: 20 })
  ok('非法配置值请求回退 high', chatBodies[0]?.reasoning_effort === 'high')

  await setCfg({ effort: 'max', baseUrl: 'https://example.invalid/v1', apiFormat: 'openai' })
  chatBodies.length = 0
  await llm.chat([{ role: 'user', content: 'hi' }], { maxTokens: 20 })
  ok('非 DeepSeek 端点不附加思考字段', !('reasoning_effort' in chatBodies[0]) && !('thinking' in chatBodies[0]), JSON.stringify(chatBodies[0]))
  chatBodies.length = 0
  await llm.chat([{ role: 'user', content: 'hi' }], {
    maxTokens: 20,
    effort: 'low',
    provider: { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-test', format: 'openai' }
  })
  ok('按实际 provider 端点判断并透传 effort', chatBodies[0]?.reasoning_effort === 'low', JSON.stringify(chatBodies[0]))

  // Anthropic 不附加 DeepSeek 专用字段
  await setCfg({ effort: 'max', baseUrl: 'https://anthropic.example/v1', apiFormat: 'anthropic' })
  const anthropicBodies = []
  globalThis.fetch = async (url, opts = {}) => {
    anthropicBodies.push(JSON.parse(opts.body || '{}'))
    return Response.json({ content: [{ type: 'text', text: 'ok' }] })
  }
  await llm.chat([{ role: 'user', content: 'hi' }], { maxTokens: 20 })
  ok('Anthropic 协议不附加 DeepSeek 专用字段', !('reasoning_effort' in anthropicBodies[0]) && !('thinking' in anthropicBodies[0]), JSON.stringify(anthropicBodies[0]))

  // 摘要显式轻档
  await setCfg({ effort: 'max', baseUrl: 'https://api.deepseek.com/v1', apiFormat: 'openai', pageImage: 'never' })
  const summaryBodies = []
  globalThis.fetch = async (url, opts = {}) => {
    summaryBodies.push(JSON.parse(opts.body || '{}'))
    return Response.json({ choices: [{ message: { content: '摘要成功' } }] })
  }
  await saveDoc('c8aa001', '摘要档位', { summary: '', hash: 'h-summary-effort' })
  await ensureSummary('c8aa001')
  ok('摘要请求使用轻档', summaryBodies[0]?.reasoning_effort === 'low', JSON.stringify(summaryBodies[0]))

  // 主问答与续写
  const streamBodies = []
  globalThis.fetch = async (url, opts = {}) => {
    const body = JSON.parse(opts.body || '{}')
    streamBodies.push(body)
    return openaiSse('回答')
  }
  const id = 'c8aa002'
  await saveDoc(id, '主问答档位', { summary: '已有' })
  const ask = await askRun({ docId: id, question: '主问答', anchor: { kind: 'doc', page: 1, quote: '' } })
  const nodeId = ask.events.find((e) => e.type === 'done')?.node?.id
  ok('主问答请求使用全局 max', streamBodies[0]?.reasoning_effort === 'max', JSON.stringify(streamBodies[0]))
  ok('主问答完成', Boolean(nodeId), ask.text.slice(0, 120))
  const resume = await askRun({ docId: id, nodeId }, { resume: true })
  ok('续写请求使用全局 max', streamBodies[1]?.reasoning_effort === 'max', JSON.stringify(streamBodies[1]))
  ok('续写完成', resume.status === 200 && resume.events.some((e) => e.type === 'done'), resume.text.slice(0, 120))

  // 短标题
  const titleBodies = []
  globalThis.fetch = async (url, opts = {}) => {
    titleBodies.push(JSON.parse(opts.body || '{}'))
    return Response.json({ choices: [{ message: { content: '光反应机制' } }] })
  }
  const title = await summarizeQuestion('光反应发生在哪里', '', '类囊体薄膜')
  ok('短标题请求使用全局 max', titleBodies[0]?.reasoning_effort === 'max', JSON.stringify(titleBodies[0]))
  ok('短标题生成成功', title === '光反应机制', String(title))
} catch (e) {
  ok('08 异常：' + (e?.message || e), false, e?.stack)
}

/* ================= 09 知识库进入模型检索 ================= */
console.log('\n=== 09 知识库进入模型检索 ===')
try {
  await setCfg({ effort: 'high', baseUrl: 'https://api.deepseek.com/v1', apiFormat: 'openai', pageImage: 'never' })
  const anchorId = 'c9aa001'
  const kbId = 'c9aa002'
  await saveDoc(anchorId, '当前课程文档', { summary: '当前文档摘要', pages: [{ no: 1, text: '当前文档正文' }] })
  await saveDoc(kbId, '知识库参考资料', { summary: '知识库摘要', pages: [{ no: 1, text: 'KB_SECRET_9f3 参考资料正文' }] })
  await store.setKnowledge(anchorId, [kbId])
  const bodies = []
  let round = 0
  globalThis.fetch = async (url, opts = {}) => {
    bodies.push(JSON.parse(opts.body || '{}'))
    round++
    if (round === 1) {
      return openaiSse('', { toolCall: { name: 'search_docs', arguments: JSON.stringify({ query: 'KB_SECRET_9f3' }) } })
    }
    return openaiSse('知识库回答')
  }
  const r = await askRun({ docId: anchorId, question: '按知识库回答', anchor: { kind: 'doc', page: 1, quote: '' } })
  ok('知识库问答完成', r.status === 200 && r.events.some((e) => e.type === 'done'), r.text.slice(0, 120))
  ok('提示词出现知识库标题与检索说明', JSON.stringify(bodies[0]?.messages || []).includes('【知识库') && JSON.stringify(bodies[0]?.messages || []).includes('《知识库参考资料》'), JSON.stringify(bodies[0]?.messages || []).slice(0, 300))
  const toolMsg = [...(bodies[1]?.messages || [])].reverse().find((m) => m.role === 'tool')
  ok('search_docs 能检索到知识库正文', String(toolMsg?.content || '').includes('KB_SECRET_9f3') && String(toolMsg?.content || '').includes('《知识库参考资料》'), String(toolMsg?.content || '').slice(0, 180))
  ok('提示词没有把知识库当组内文档', !JSON.stringify(bodies[0]?.messages || []).includes('【文档组（'))
  await store.clearKnowledge(anchorId)
} catch (e) {
  ok('09 异常：' + (e?.message || e), false, e?.stack)
}

/* ================= 10 请求 JSON 清理孤立代理字符 ================= */
console.log('\n=== 10 请求 JSON 清理孤立代理字符 ===')
try {
  await setCfg({ effort: 'high', baseUrl: 'https://api.deepseek.com/v1', apiFormat: 'openai', pageImage: 'never' })
  let raw = ''
  globalThis.fetch = async (url, opts = {}) => {
    raw = String(opts.body || '')
    return Response.json({ choices: [{ message: { content: 'ok' } }] })
  }
  await llm.chat([{ role: 'user', content: '前\uD83D后 𝑥' }], { maxTokens: 20 })
  const sent = JSON.parse(raw)
  const text = sent.messages?.[0]?.content || ''
  ok('孤立高代理字符发送前被替换', !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(text) && text.includes('\uFFFD'), JSON.stringify(text))
  ok('合法代理对（数学符号）保持完整', text.includes('𝑥'), JSON.stringify(text))
} catch (e) {
  ok('10 异常：' + (e?.message || e), false, e?.stack)
}
globalThis.fetch = origFetch

await rm(DATA, { recursive: true, force: true }).catch(() => {})
console.log(`\n=== v204 模型/请求测试结果 ===\n通过 ${pass} 项，失败 ${fails.length} 项`)
if (fails.length) {
  console.log(fails.join('\n'))
  process.exitCode = 1
}
