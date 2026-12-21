// v204 缺陷回归（存储 / 摘要 / 用量 / read_pages）
// 用法：node scripts/test-v204-api.mjs
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import { mkdtemp, readFile, rm, stat, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'

const DATA = await mkdtemp(join(tmpdir(), 'doctree-v204-'))
process.env.DOCTREE_DATA = DATA

const store = await import('../lib/store.mjs')
const { ensureSummary } = await import('../lib/services/summary.mjs')
const { runAsk } = await import('../lib/services/ask.mjs')
const { importDoc, purgeDoc, hideDoc } = await import('../lib/routes/docs.mjs')
const { setHighlights, setInstruction } = await import('../lib/routes/ask.mjs')
const { usage } = await import('../lib/routes/state.mjs')
const { mergeGroups: mergeGroupsRoute } = await import('../lib/routes/groups.mjs')
const { shortenNode } = await import('../lib/routes/nodes.mjs')
const { execTool, buildAskMessages } = await import('../lib/context.mjs')
const { ensureKnowledgeOcr, getOcrStatus } = await import('../lib/services/ocr.mjs')
const desktopUsage = await import('../lib/usage.mjs')
const mobileUsage = await import('../mobile/src/usage.js')
const { appendUsage } = desktopUsage
const llm = await import('../lib/llm.mjs')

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

async function invoke(handler, { body, raw, headers = {}, params = {} } = {}) {
  const buf = raw ?? Buffer.from(JSON.stringify(body ?? {}))
  const req = Readable.from([buf])
  req.headers = { 'content-type': 'application/json', 'x-doctree-client': 'v204-test', ...headers }
  let text = ''
  const res = new Writable({
    write(chunk, enc, cb) {
      text += chunk
      cb()
    }
  })
  res.writeHead = (code) => {
    res.statusCode = code
  }
  await handler({ req, res, params })
  let json = null
  try {
    json = JSON.parse(text)
  } catch {}
  return { status: res.statusCode || 200, text, json }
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

function openaiSse(text, { finish = 'stop', toolCall = null } = {}) {
  const chunks = []
  if (toolCall) {
    chunks.push({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: toolCall }] } }] })
    chunks.push({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
  } else {
    chunks.push({ choices: [{ delta: { content: text }, finish_reason: finish }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })
  }
  return new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' }
  })
}

function oneGate() {
  let release
  let open
  const started = new Promise((r) => {
    open = r
  })
  return {
    started,
    markStarted: () => open(),
    wait: () =>
      new Promise((r) => {
        release = r
      }),
    release: () => release && release()
  }
}

await mkdir(join(DATA, 'docs'), { recursive: true })
await mkdir(join(DATA, 'trees'), { recursive: true })
await mkdir(join(DATA, 'files'), { recursive: true })
await setCfg()
const origFetch = globalThis.fetch
const origRename = fsp.rename

/* ================= 01 合并分组 ================= */
console.log('\n=== 01 合并分组保留当前有效内容 ===')
try {
  const [a, b, c, d] = ['a10001', 'b10001', 'c10001', 'd10001']
  for (const id of [a, b, c, d]) await saveDoc(id, '文档-' + id)
  const now = Date.now()
  await store.saveTree(a, {
    nodes: {
      aa0001: { id: 'aa0001', docId: a, question: 'q1', answer: 'partial', stopped: true, createdAt: now },
      aa0002: { id: 'aa0002', docId: a, question: 'q2', answer: 'later', createdAt: now + 1 }
    }
  })
  const ab = await store.createGroup('AB', [a, b])
  const cd = await store.createGroup('CD', [c, d])
  await store.updateTree(c, (tree) => {
    tree.nodes.cc0001 = { id: 'cc0001', docId: c, question: 'cd-only', answer: '保留', createdAt: now + 2 }
    return tree
  })
  await store.updateTree(a, (tree) => {
    const n = tree.nodes.aa0001
    n.answer = 'complete'
    delete n.stopped
    n.short = 'NEW'
    n.shortV = 2
    delete tree.nodes.aa0002
    return tree
  })
  ok('合并前来源组已是新答案', (await store.getTree(a)).nodes.aa0001.answer === 'complete')
  const merged = await store.mergeGroups(ab.id, cd.id)
  ok('合并成功返回目标组', merged?.id === cd.id)
  const ta = await store.getTree(a)
  const td = await store.getTree(d)
  ok('合并保留完整回答', ta.nodes.aa0001?.answer === 'complete', JSON.stringify(ta.nodes.aa0001))
  ok('合并保留 stopped=false', ta.nodes.aa0001?.stopped === undefined, JSON.stringify(ta.nodes.aa0001))
  ok('合并保留短标题', ta.nodes.aa0001?.short === 'NEW' && ta.nodes.aa0001?.shortV === 2, JSON.stringify(ta.nodes.aa0001))
  ok('已删节点不复活', !ta.nodes.aa0002, JSON.stringify(ta.nodes.aa0002))
  ok('目标组独有节点保留', ta.nodes.cc0001?.answer === '保留')
  ok('A 与 D 读到同一棵树', JSON.stringify(ta) === JSON.stringify(td))
  const groups = await store.listGroups()
  ok('来源组已清理', groups.length === 1 && groups[0].id === cd.id, JSON.stringify(groups.map((g) => g.id)))
  const docs = await store.listDocs()
  ok('成员归属目标组', [a, b, c, d].every((id) => docs.find((x) => x.id === id)?.groupId === cd.id))
  const direct = JSON.parse(await readFile(join(DATA, 'trees', `group-${cd.id}.json`), 'utf8'))
  ok('磁盘文件与读取一致', direct.nodes.aa0001?.answer === 'complete' && direct.nodes.cc0001)

  // 普通独立文档加入组仍带入历史
  const [e, f, g] = ['e10001', 'f10001', 'e10002']
  for (const id of [e, f, g]) await saveDoc(id, '独立-' + id)
  await store.saveTree(f, { nodes: { ff0001: { id: 'ff0001', docId: f, question: 'f', answer: 'f', createdAt: now } } })
  await store.saveTree(g, { nodes: { ee0002: { id: 'ee0002', docId: g, question: 'g', answer: 'g', createdAt: now } } })
  const ef = await store.createGroup('EF', [e, f])
  ok('建组带入独立树历史', Boolean((await store.getTree(e)).nodes.ff0001))
  await store.updateGroup(ef.id, { add: [g] })
  const treeEF = await store.getTree(e)
  ok('加成员带入独立树且不丢原节点', Boolean(treeEF.nodes.ff0001 && treeEF.nodes.ee0002))

  // 合并期间短标题写回
  await setCfg({ effort: 'high' })
  const [x1, x2, y1, y2] = ['a20001', 'a20002', 'a20003', 'a20004']
  for (const id of [x1, x2, y1, y2]) await saveDoc(id, '并发-' + id)
  const xg = await store.createGroup('X', [x1, x2])
  const yg = await store.createGroup('Y', [y1, y2])
  const titleNode = { id: 'ab0001', docId: x1, question: '请解释标题', answer: '回答', createdAt: now }
  await store.updateTree(x1, (tree) => {
    tree.nodes[titleNode.id] = titleNode
    return tree
  })
  const gate = oneGate()
  globalThis.fetch = async (url, opts = {}) => {
    const body = JSON.parse(opts.body || '{}')
    const sys = (body.messages || []).find((m) => m.role === 'system')?.content || ''
    if (sys.includes('标题生成器')) {
      gate.markStarted()
      await gate.wait()
      return Response.json({ choices: [{ message: { content: '并发短标题' } }] })
    }
    return Response.json({ choices: [{ message: { content: 'ok' } }] })
  }
  const shortening = invoke(shortenNode, { body: { docId: x1, nodeId: titleNode.id } })
  await gate.started
  await store.mergeGroups(xg.id, yg.id)
  gate.release()
  const sr = await shortening
  const mergedTree = await store.getTree(y1)
  ok('合并期间短标题请求成功', sr.status === 200 && Boolean(sr.json?.short), sr.text)
  ok('短标题写入合并后的树', mergedTree.nodes[titleNode.id]?.shortV === 2 && mergedTree.nodes[titleNode.id]?.short === '并发短标题', JSON.stringify(mergedTree.nodes[titleNode.id]))
  ok('来源组已删除', !(await store.listGroups()).some((g2) => g2.id === xg.id))

  // 合并期间同 id 不同内容：明确冲突
  const [p1, p2, q1, q2] = ['a30001', 'a30002', 'a30003', 'a30004']
  for (const id of [p1, p2, q1, q2]) await saveDoc(id, '冲突-' + id)
  const pg = await store.createGroup('P', [p1, p2])
  const qg = await store.createGroup('Q', [q1, q2])
  const cid = 'ac0009'
  await store.updateTree(p1, (tree) => {
    tree.nodes[cid] = { id: cid, docId: p1, question: 'same', answer: 'P', createdAt: now }
    return tree
  })
  await store.updateTree(q1, (tree) => {
    tree.nodes[cid] = { id: cid, docId: q1, question: 'same', answer: 'Q', createdAt: now }
    return tree
  })
  let conflict = null
  try {
    await store.mergeGroups(pg.id, qg.id)
  } catch (e) {
    conflict = e
  }
  ok('同 id 不同内容合并明确报冲突', conflict?.status === 409, conflict?.message)
  ok('冲突时两组都保留', (await store.listGroups()).filter((g2) => [pg.id, qg.id].includes(g2.id)).length === 2)
  ok('冲突时来源内容不变', (await store.getTree(p1)).nodes[cid]?.answer === 'P')
  ok('冲突时目标内容不变', (await store.getTree(q1)).nodes[cid]?.answer === 'Q')
  const routeRes = await invoke(mergeGroupsRoute, { body: { from: pg.id, to: qg.id } }).catch((e) => e)
  ok('冲突通过路由表现为 409', routeRes?.status === 409, String(routeRes?.message || routeRes?.status))

  // 目标树写入失败：来源组仍可读
  const [m1, m2, n1, n2] = ['a40001', 'a40002', 'a40003', 'a40004']
  for (const id of [m1, m2, n1, n2]) await saveDoc(id, '写失败-' + id)
  const mg = await store.createGroup('M', [m1, m2])
  const ng = await store.createGroup('N', [n1, n2])
  await store.updateTree(m1, (tree) => {
    tree.nodes.ae0001 = { id: 'ae0001', docId: m1, question: 'm', answer: 'm', createdAt: now }
    return tree
  })
  const targetPath = join(DATA, 'trees', `group-${ng.id}.json`)
  let writeFailed = false
  fsp.rename = async (from, to) => {
    if (String(to) === targetPath) throw Object.assign(new Error('injected write failure'), { code: 'EIO' })
    return origRename(from, to)
  }
  try {
    await store.mergeGroups(mg.id, ng.id)
  } catch {
    writeFailed = true
  } finally {
    fsp.rename = origRename
  }
  ok('目标树写入失败会中止合并', writeFailed)
  const stillGroups = await store.listGroups()
  ok('写入失败后两组仍在', stillGroups.some((g2) => g2.id === mg.id) && stillGroups.some((g2) => g2.id === ng.id))
  ok('写入失败后来源树仍可读', (await store.getTree(m1)).nodes.ae0001?.answer === 'm')
  ok('写入失败后来源成员未变', (await store.getTree(m2)).nodes.ae0001?.answer === 'm')
  await setCfg()
} catch (e) {
  ok('01 异常：' + (e?.message || e), false, e?.stack)
}
globalThis.fetch = origFetch
fsp.rename = origRename

/* ================= 03 重组/迁移保留共享历史 ================= */
console.log('\n=== 03 重新分组与迁移不丢未归属历史 ===')
try {
  // 复现：ABC 组中有一个 docId=A 的节点，删除 A 后用 B/C 重建组。
  const [a, b, c] = ['d31001', 'd31002', 'd31003']
  for (const id of [a, b, c]) await saveDoc(id, '重组-' + id)
  const abc = await store.createGroup('ABC', [a, b, c])
  const now = Date.now()
  await store.saveTree(b, {
    nodes: {
      abc123: { id: 'abc123', docId: a, answer: 'original', short: '历史节点', shortV: 2, createdAt: now },
      bc0001: { id: 'bc0001', docId: b, answer: 'b-node', createdAt: now + 1 }
    }
  })
  await store.deleteDoc(a)
  const before = await store.getTree(b)
  ok('删除 A 后 B 仍能读到共享节点', Boolean(before.nodes.abc123))
  await store.createGroup('BC', [b, c])
  const after = await store.getTree(b)
  ok('重建分组保留未归属现存成员的节点', JSON.stringify(after.nodes) === JSON.stringify(before.nodes), JSON.stringify({ before: before.nodes, after: after.nodes }))
  ok('重建分组不恢复已删文档记录', (await store.getDoc(a)) === null)
  ok('旧 ABC 组已清理', !(await store.listGroups()).some((g) => g.id === abc.id))

  // 全部成员转入已有组：完整迁移来源组当前有效树一次。
  const [d, e, f, t1, t2] = ['d32001', 'd32002', 'd32003', 'd32004', 'd32005']
  for (const id of [d, e, f, t1, t2]) await saveDoc(id, '迁入-' + id)
  const def = await store.createGroup('DEF', [d, e, f])
  await store.saveTree(e, { nodes: { de0001: { id: 'de0001', docId: d, answer: 'from-d', createdAt: now } } })
  const target = await store.createGroup('T', [t1, t2])
  await store.updateGroup(target.id, { add: [d, e, f] })
  const tTree = await store.getTree(t1)
  ok('全部成员转入已有组完整迁移有效树', Boolean(tTree.nodes.de0001), JSON.stringify(tTree.nodes))
  ok('全部成员迁走后来源组清理', !(await store.listGroups()).some((g) => g.id === def.id))
  ok('全部成员归属目标组', (await store.listDocs()).filter((x) => [d, e, f].includes(x.id)).every((x) => x.groupId === target.id))

  // 部分迁移：只带走所选成员分支和必要祖先，原组保留其余历史。
  const [p1, p2, p3, p4, p5] = ['d33001', 'd33002', 'd33003', 'd33004', 'd33005']
  for (const id of [p1, p2, p3, p4, p5]) await saveDoc(id, '部分-' + id)
  const pg = await store.createGroup('P', [p1, p2, p3, p4, p5])
  await store.saveTree(p2, {
    nodes: {
      pp0002: { id: 'pp0002', docId: p2, answer: 'parent-root', createdAt: now },
      pp0003: { id: 'pp0003', docId: p2, answer: 'stay-in-old', createdAt: now + 1 },
      pp0001: { id: 'pp0001', docId: p1, parentId: 'pp0002', answer: 'child-of-p1', createdAt: now + 2 }
    }
  })
  await store.createGroup('P15', [p1, p5])
  const movedP = await store.getTree(p1)
  const oldP = await store.getTree(p3)
  ok('部分迁移带走所选节点', Boolean(movedP.nodes.pp0001))
  ok('部分迁移带必要祖先', Boolean(movedP.nodes.pp0002))
  ok('部分迁移不带无关分支', !movedP.nodes.pp0003, JSON.stringify(movedP.nodes))
  ok('原组保留其余历史和迁出分支', Boolean(oldP.nodes.pp0002 && oldP.nodes.pp0003 && oldP.nodes.pp0001), JSON.stringify(oldP.nodes))
  ok('原组仍存在', (await store.listGroups()).some((g) => g.id === pg.id))

  const deepIds = ['d39001', 'd39002', 'd39003', 'd39004']
  for (const id of deepIds) await saveDoc(id, '深层-' + id)
  await store.createGroup('deep', deepIds.slice(0, 3))
  const chain = {}
  let parentId = null
  for (let i = 0; i < 80; i++) {
    const id = String(300000 + i)
    chain[id] = { id, docId: deepIds[i === 79 ? 0 : 1], parentId }
    parentId = id
  }
  await store.saveTree(deepIds[0], { nodes: chain })
  await store.createGroup('move', [deepIds[0], deepIds[3]])
  const migrated = (await store.getTree(deepIds[0])).nodes
  ok('跨文档迁移完整保留 80 层祖先', Object.keys(migrated).length === 80 &&
    Object.values(migrated).every(n => !n.parentId || migrated[n.parentId]))

  // 同 ID 不同内容：409 且两边不变。
  const [x1, x2, y1, y2] = ['d34001', 'd34002', 'd34003', 'd34004']
  for (const id of [x1, x2, y1, y2]) await saveDoc(id, '冲突迁移-' + id)
  const xg = await store.createGroup('X', [x1, x2])
  const yg = await store.createGroup('Y', [y1, y2])
  await store.saveTree(x1, { nodes: { cc0001: { id: 'cc0001', docId: x1, answer: 'X', createdAt: now } } })
  await store.saveTree(y1, { nodes: { cc0001: { id: 'cc0001', docId: y1, answer: 'Y', createdAt: now } } })
  let conflict = null
  try {
    await store.updateGroup(yg.id, { add: [x1] })
  } catch (e) {
    conflict = e
  }
  ok('迁移同 id 不同内容报 409', conflict?.status === 409, conflict?.message)
  ok('迁移冲突不改变来源树', (await store.getTree(x1)).nodes.cc0001?.answer === 'X')
  ok('迁移冲突不改变目标树', (await store.getTree(y1)).nodes.cc0001?.answer === 'Y')
  ok('迁移冲突不改变成员关系', (await store.listDocs()).find((x) => x.id === x1)?.groupId === xg.id)
} catch (e) {
  ok('03 异常：' + (e?.message || e), false, e?.stack)
}

/* ================= 05 节点用量轮数 ================= */
console.log('\n=== 05 首答轮数从 0 累计 ===')
try {
  for (const [label, mod] of [
    ['桌面', desktopUsage],
    ['移动', mobileUsage]
  ]) {
    const n1 = { id: 'round-node-1', docId: 'round-doc-1', createdAt: 1000 }
    const first = mod.appendUsage(n1, { total: 100, rounds: 1 }, { docId: 'round-doc-1' })
    ok(`${label}：首答节点与事件均为 1 轮`, first.rounds === 1 && n1.usageEvents?.[0]?.rounds === 1, JSON.stringify({ usage: first, events: n1.usageEvents }))
    const second = mod.appendUsage(n1, { total: 20, rounds: 1 }, { docId: 'round-doc-1' })
    ok(`${label}：续写后 2 轮 / 120 token`, second.rounds === 2 && second.total === 120 && n1.usageEvents?.length === 2, JSON.stringify({ usage: second, events: n1.usageEvents }))

    const n2 = { id: 'round-node-2', docId: 'round-doc-2', createdAt: 1000 }
    const multi = mod.appendUsage(n2, { total: 50, rounds: 4 }, { docId: 'round-doc-2' })
    ok(`${label}：单次多轮工具调用保持 4 轮`, multi.rounds === 4 && n2.usageEvents?.[0]?.rounds === 4, JSON.stringify(multi))

    const legacy = { id: 'round-node-3', docId: 'round-doc-3', createdAt: 1000, usage: { total: 100, rounds: 2 } }
    const rebuilt = mod.mergeUsageTotals(legacy.usage, { total: 20, rounds: 1 })
    ok(`${label}：旧版仅有 usage 的节点续写为 3 轮`, rebuilt.rounds === 3 && rebuilt.total === 120, JSON.stringify(rebuilt))
    mod.appendUsage(legacy, { total: 20, rounds: 1 }, { docId: 'round-doc-3' })
    ok(`${label}：旧节点事件保留原轮数并追加`, legacy.usageEvents?.length === 2 && legacy.usageEvents[0].rounds === 2 && legacy.usageEvents[1].rounds === 1 && legacy.usage.rounds === 3, JSON.stringify(legacy))

    const copied = { id: 'round-node-4', docId: 'round-doc-4', createdAt: 1000, usage: { total: 100, rounds: 1 }, usageEvents: [{ id: 'legacy:round-node-4', at: 1000, docId: 'round-doc-4', total: 100, rounds: 1, input: 0, output: 0, cacheHit: 0, cacheMiss: 0 }] }
    mod.appendUsage(copied, { total: 20, rounds: 1 }, { docId: 'round-doc-4' })
    ok(`${label}：已有事件历史续写不重复减轮`, copied.usage.rounds === 2 && copied.usage.total === 120, JSON.stringify(copied.usage))
  }
} catch (e) {
  ok('05 异常：' + (e?.message || e), false, e?.stack)
}

/* ================= 08 同请求移出+加入 ================= */
console.log('\n=== 08 移出与加入同时发生时不串树 ===')
try {
  const [a, b, c, d] = ['d38001', 'd38002', 'd38003', 'd38004']
  for (const id of [a, b, c, d]) await saveDoc(id, '批量-' + id)
  const now = Date.now()
  const g = await store.createGroup('ABC', [a, b, c])
  await store.saveTree(a, {
    nodes: {
      oa0001: { id: 'oa0001', docId: a, answer: 'A', createdAt: now },
      ob0001: { id: 'ob0001', docId: b, answer: 'B', createdAt: now + 1 }
    }
  })
  await store.saveTree(d, { nodes: { od0001: { id: 'od0001', docId: d, answer: 'D', createdAt: now + 2 } } })
  await store.updateGroup(g.id, { remove: [c], add: [d] })
  const cTree = await store.getTree(c)
  const merged = await store.getTree(a)
  ok('移出的 C 只有 A/B 历史，不含 D', Boolean(cTree.nodes.oa0001 && cTree.nodes.ob0001) && !cTree.nodes.od0001, JSON.stringify(cTree.nodes))
  ok('目标组同时有 A/B/D', Boolean(merged.nodes.oa0001 && merged.nodes.ob0001 && merged.nodes.od0001), JSON.stringify(merged.nodes))
  ok('C 已是独立文档', (await store.listDocs()).find((x) => x.id === c)?.groupId === null)

  // 同一 ID 同时 remove / add：移出优先。
  const [r1, r2, r3] = ['d38101', 'd38102', 'd38103']
  for (const id of [r1, r2, r3]) await saveDoc(id, '同ID-' + id)
  const rg = await store.createGroup('R', [r1, r2, r3])
  await store.updateGroup(rg.id, { remove: [r1], add: [r1] })
  const rDocs = await store.listDocs()
  ok('同 ID 移出优先：r1 不在组内', rDocs.find((x) => x.id === r1)?.groupId === null)
  ok('同 ID 移出优先：r2/r3 仍在组内', rDocs.find((x) => x.id === r2)?.groupId === rg.id && rDocs.find((x) => x.id === r3)?.groupId === rg.id)

  // 冲突失败后原树不变。
  const [m1, m2, k1, k2] = ['d38201', 'd38202', 'd38203', 'd38204']
  for (const id of [m1, m2, k1, k2]) await saveDoc(id, '失败-' + id)
  const mg = await store.createGroup('M', [m1, m2])
  const kg = await store.createGroup('K', [k1, k2])
  await store.saveTree(m1, { nodes: { zz0001: { id: 'zz0001', docId: m1, answer: 'M', createdAt: now } } })
  await store.saveTree(k1, { nodes: { zz0001: { id: 'zz0001', docId: k1, answer: 'K', createdAt: now } } })
  let failed = null
  try {
    await store.updateGroup(mg.id, { remove: [m2], add: [k1] })
  } catch (e) {
    failed = e
  }
  ok('移出+加入冲突报 409', failed?.status === 409, failed?.message)
  ok('冲突后来源 M 树和成员不变', (await store.getTree(m1)).nodes.zz0001?.answer === 'M' && (await store.listDocs()).find((x) => x.id === m2)?.groupId === mg.id)
  ok('冲突后目标 K 树不变', (await store.getTree(k1)).nodes.zz0001?.answer === 'K' && (await store.listDocs()).find((x) => x.id === k1)?.groupId === kg.id)
} catch (e) {
  ok('08 异常：' + (e?.message || e), false, e?.stack)
}

/* ================= 02 摘要写回 ================= */
console.log('\n=== 02 摘要局部写回，不覆盖/不复活 ===')
async function importTxt(name, body) {
  return invoke(importDoc, {
    raw: Buffer.from(body),
    headers: { 'content-type': 'text/plain', 'x-filename': encodeURIComponent(name) }
  })
}
try {
  // 摘要 + 高亮
  const gate1 = oneGate()
  let summaryCalls1 = 0
  globalThis.fetch = async (url, opts = {}) => {
    const body = JSON.parse(opts.body || '{}')
    const sys = (body.messages || []).find((m) => m.role === 'system')?.content || ''
    if (sys.includes('文档分析助手')) {
      summaryCalls1++
      gate1.markStarted()
      await gate1.wait()
      return Response.json({ choices: [{ message: { content: '摘要-1' } }] })
    }
    return Response.json({ choices: [{ message: { content: '好的' } }] })
  }
  let imp = await importTxt('摘要高亮.txt', '摘要测试内容')
  const id1 = imp.json.doc.id
  await gate1.started
  const hlr = await invoke(setHighlights, {
    body: { docId: id1, highlights: [{ page: 1, quote: 'hi' }] }
  })
  ok('摘要期间写入高亮成功', hlr.status === 200 && hlr.json?.count === 1, hlr.text)
  const sp1 = ensureSummary(id1)
  gate1.release()
  await sp1
  const d1 = await store.getDoc(id1)
  ok('摘要写入成功', d1.summary === '摘要-1', JSON.stringify(d1.summary))
  ok('摘要写回后高亮仍在', d1.highlights?.[0]?.quote === 'hi', JSON.stringify(d1.highlights))
  ok('摘要任务没有重复调用', summaryCalls1 === 1, String(summaryCalls1))
  const disk1 = JSON.parse(await readFile(join(DATA, 'docs', `${id1}.json`), 'utf8'))
  ok('重启后磁盘摘要与高亮并存', disk1.summary === '摘要-1' && disk1.highlights?.[0]?.quote === 'hi')

  // 摘要期间隐藏 / 改指令 / 连续两次改高亮
  const gate2 = oneGate()
  let summaryCalls2 = 0
  globalThis.fetch = async (url, opts = {}) => {
    const body = JSON.parse(opts.body || '{}')
    const sys = (body.messages || []).find((m) => m.role === 'system')?.content || ''
    if (sys.includes('文档分析助手')) {
      summaryCalls2++
      gate2.markStarted()
      await gate2.wait()
      return Response.json({ choices: [{ message: { content: '摘要-2' } }] })
    }
    return Response.json({ choices: [{ message: { content: '收到指令' } }] })
  }
  imp = await importTxt('摘要指令.txt', '摘要测试内容二')
  const id2 = imp.json.doc.id
  await gate2.started
  await invoke(setHighlights, { body: { docId: id2, highlights: [{ page: 1, quote: 'first' }] } })
  await invoke(setHighlights, { body: { docId: id2, highlights: [{ page: 1, quote: 'second' }] } })
  const hideRes = await invoke(hideDoc, { params: { id: id2 } })
  const instrRes = await invoke(setInstruction, { body: { docId: id2, text: '以后用英文回答' } })
  const sp2 = ensureSummary(id2)
  gate2.release()
  await sp2
  const d2 = await store.getDoc(id2)
  ok('隐藏/指令接口成功', hideRes.status === 200 && instrRes.status === 200, hideRes.text + ' / ' + instrRes.text)
  ok('摘要写回后隐藏状态仍在', d2.hidden === true)
  ok('摘要写回后指令仍在', Array.isArray(d2.instructions) && d2.instructions.includes('以后用英文回答'), JSON.stringify(d2.instructions))
  ok('连续两次高亮保留最后一次', d2.highlights?.length === 1 && d2.highlights[0].quote === 'second', JSON.stringify(d2.highlights))
  ok('摘要内容正确', d2.summary === '摘要-2' && summaryCalls2 === 1)

  // 摘要期间删除：不得复活
  const gate3 = oneGate()
  globalThis.fetch = async (url, opts = {}) => {
    const body = JSON.parse(opts.body || '{}')
    const sys = (body.messages || []).find((m) => m.role === 'system')?.content || ''
    if (sys.includes('文档分析助手')) {
      gate3.markStarted()
      await gate3.wait()
      return Response.json({ choices: [{ message: { content: '不应写回的摘要' } }] })
    }
    return Response.json({ choices: [{ message: { content: 'ok' } }] })
  }
  imp = await importTxt('摘要删除.txt', '摘要测试内容三')
  const id3 = imp.json.doc.id
  await gate3.started
  const sp3 = ensureSummary(id3)
  const purge = await invoke(purgeDoc, { body: { id: id3 } })
  gate3.release()
  await sp3
  ok('彻底删除接口成功', purge.status === 200)
  ok('摘要返回后文档不存在', (await store.getDoc(id3)) === null)
  ok('摘要返回后列表不含文档', !(await store.listDocs()).some((x) => x.id === id3))
  let fileMissing = false
  try {
    await stat(join(DATA, 'files', `${id3}.txt`))
  } catch {
    fileMissing = true
  }
  ok('摘要返回后原文件不存在', fileMissing)
  let docJsonMissing = false
  try {
    await stat(join(DATA, 'docs', `${id3}.json`))
  } catch {
    docJsonMissing = true
  }
  ok('摘要返回后文档 JSON 不存在', docJsonMissing)

  // 导入后立即提问：摘要任务共享
  const gate4 = oneGate()
  let summaryCalls4 = 0
  globalThis.fetch = async (url, opts = {}) => {
    const body = JSON.parse(opts.body || '{}')
    const sys = (body.messages || []).find((m) => m.role === 'system')?.content || ''
    if (sys.includes('文档分析助手')) {
      summaryCalls4++
      gate4.markStarted()
      await gate4.wait()
      return Response.json({ choices: [{ message: { content: '摘要-4' } }] })
    }
    if (body.stream) return openaiSse('提问成功')
    return Response.json({ choices: [{ message: { content: 'ok' } }] })
  }
  imp = await importTxt('摘要提问.txt', '摘要测试内容四')
  const id4 = imp.json.doc.id
  await gate4.started
  const ask = await askRun({ docId: id4, question: '摘要进行中提问', anchor: { kind: 'doc', page: 1, quote: '' } })
  ok('导入后立即提问成功', ask.status === 200 && ask.events.some((e) => e.type === 'done'), ask.text.slice(0, 200))
  const sp4 = ensureSummary(id4)
  gate4.release()
  await sp4
  ok('导入与首次提问共享摘要任务', summaryCalls4 === 1, String(summaryCalls4))
  ok('共享摘要最终落盘', (await store.getDoc(id4)).summary === '摘要-4')

  // 摘要模型失败后释放任务，下次可重试
  let retryCalls = 0
  globalThis.fetch = async () => {
    retryCalls++
    if (retryCalls === 1) return new Response('bad request', { status: 400, headers: { 'content-type': 'text/plain' } })
    return Response.json({ choices: [{ message: { content: '重试摘要' } }] })
  }
  const id5 = 'f20005'
  await saveDoc(id5, '重试摘要', { summary: '', hash: 'h-retry' })
  const first = await ensureSummary(id5)
  ok('摘要首次失败不抛异常', first === null)
  const second = await ensureSummary(id5)
  ok('摘要失败后释放任务并可重试', Boolean(second) && retryCalls === 2 && (await store.getDoc(id5)).summary === '重试摘要', `calls=${retryCalls}`)
} catch (e) {
  ok('02 异常：' + (e?.message || e), false, e?.stack)
}
globalThis.fetch = origFetch

/* ================= 07 用量去重 ================= */
console.log('\n=== 07 分组变化不重复累计用量 ===')
try {
  // 前面 02 的提问也记了用量；这一节用干净的文档库精确核对。
  for (const d of await store.listDocs()) await store.deleteDoc(d.id)
  const ids = ['b10001', 'b10002', 'b10003', 'b10004']
  for (const id of ids) await saveDoc(id, '用量-' + id)
  const g = await store.createGroup('用量组', ids)
  const at = new Date(2026, 11, 10, 12, 0, 0).getTime()
  const nodeUsage = { input: 60, output: 40, cacheHit: 10, cacheMiss: 50, total: 100, rounds: 1 }
  const nid = 'bd0001'
  await store.updateTree(ids[0], (tree) => {
    tree.nodes[nid] = { id: nid, docId: ids[0], question: '历史用量', answer: 'a', createdAt: at, usage: { ...nodeUsage } }
    return tree
  })
  const dayOf = (t) => {
    const d = new Date(t)
    const p = (n) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
  }
  const usageOf = async () => (await invoke(usage)).json
  let u = await usageOf()
  ok('解散前用量 100', u.totals.total === 100 && u.totals.requests === 1 && u.totals.rounds === 1, JSON.stringify(u.totals))
  ok('解散前按日统计正确', u.days.length === 1 && u.days[0].date === dayOf(at) && u.days[0].total === 100, JSON.stringify(u.days))
  ok('解散前归到组', u.docs.length === 1 && u.docs[0].title === '用量组' && u.docs[0].total === 100, JSON.stringify(u.docs))

  await store.updateGroup(g.id, { remove: [ids[3]] })
  u = await usageOf()
  ok('移出成员后用量仍 100', u.totals.total === 100 && u.totals.requests === 1, JSON.stringify(u.totals))

  await store.dissolveGroup(g.id)
  u = await usageOf()
  ok('解散后用量仍 100', u.totals.total === 100 && u.totals.requests === 1 && u.totals.rounds === 1, JSON.stringify(u.totals))
  ok('解散后缓存命中量不放大', u.totals.cacheHit === 10 && u.totals.cacheMiss === 50, JSON.stringify(u.totals))
  ok('解散后按日统计不放大', u.days.length === 1 && u.days[0].total === 100, JSON.stringify(u.days))
  ok('解散后归到一个来源文档', u.docs.length === 1 && u.docs[0].title === '用量-b10001' && u.docs[0].total === 100, JSON.stringify(u.docs))

  const g2 = await store.createGroup('重新组', ids)
  u = await usageOf()
  ok('重新建组后用量仍 100', u.totals.total === 100 && u.totals.requests === 1, JSON.stringify(u.totals))
  await store.dissolveGroup(g2.id)
  const g3 = await store.createGroup('AB', [ids[0], ids[1]])
  const g4 = await store.createGroup('CD', [ids[2], ids[3]])
  await store.mergeGroups(g3.id, g4.id)
  u = await usageOf()
  ok('再次合并后用量仍 100', u.totals.total === 100 && u.totals.requests === 1, JSON.stringify(u.totals))

  // 两份副本各自续写 +20 / +30
  const ids2 = ['b20001', 'b20002', 'b20003', 'b20004']
  for (const id of ids2) await saveDoc(id, '续写-' + id)
  const gg = await store.createGroup('续写组', ids2)
  await store.updateTree(ids2[0], (tree) => {
    tree.nodes[nid] = { id: nid, docId: ids2[0], question: '历史用量', answer: 'a', createdAt: at, usage: { ...nodeUsage } }
    return tree
  })
  await store.dissolveGroup(gg.id)
  for (const [docId, add] of [
    [ids2[0], { input: 10, output: 10, cacheHit: 4, cacheMiss: 6, total: 20, rounds: 1 }],
    [ids2[1], { input: 15, output: 15, cacheHit: 5, cacheMiss: 10, total: 30, rounds: 1 }]
  ]) {
    const t = await store.getTree(docId)
    appendUsage(t.nodes[nid], add, { docId, at: at + 24 * 3600_000 })
    await store.saveTree(docId, t)
  }
  u = await usageOf()
  ok('两份副本分别续写后合计 150', u.totals.total === 150 && u.totals.requests === 3 && u.totals.rounds === 3, JSON.stringify(u.totals))
  ok('续写后缓存命中量累计正确', u.totals.cacheHit === 19 && u.totals.cacheMiss === 66, JSON.stringify(u.totals))
  ok('续写后历史日统计仍为 100', u.days.find((d) => d.date === dayOf(at))?.total === 100, JSON.stringify(u.days))
  ok('续写次日统计为 50', u.days.find((d) => d.date === dayOf(at + 24 * 3600_000))?.total === 50, JSON.stringify(u.days))
  ok('历史用量归到源文档、续写归到各自文档', u.docs.some((d) => d.title === '续写-b20001' && d.total === 120) && u.docs.some((d) => d.title === '续写-b20002' && d.total === 30), JSON.stringify(u.docs))

  // 只有一份副本续写 +20
  for (const d of await store.listDocs()) await store.deleteDoc(d.id)
  const ids3 = ['b30001', 'b30002', 'b30003', 'b30004']
  for (const id of ids3) await saveDoc(id, '单续写-' + id)
  const g5 = await store.createGroup('单续写组', ids3)
  await store.updateTree(ids3[0], (tree) => {
    tree.nodes[nid] = { id: nid, docId: ids3[0], question: '历史用量', answer: 'a', createdAt: at, usage: { ...nodeUsage } }
    return tree
  })
  await store.dissolveGroup(g5.id)
  const t3 = await store.getTree(ids3[0])
  appendUsage(t3.nodes[nid], { input: 10, output: 10, cacheHit: 0, cacheMiss: 20, total: 20, rounds: 1 }, { docId: ids3[0], at })
  await store.saveTree(ids3[0], t3)
  u = await usageOf()
  ok('只有一份副本续写时合计 120', u.totals.total === 120 && u.totals.requests === 2, JSON.stringify(u.totals))
} catch (e) {
  ok('07 异常：' + (e?.message || e), false, e?.stack)
}

/* ================= 10 read_pages 长页 ================= */
console.log('\n=== 10 read_pages 长页不再误判 ===')
try {
  const mk = (texts) => [{ id: 'd10001', title: '长页', pages: texts.map((text, i) => ({ no: i + 1, text })) }]
  const run = (texts, from = 1, to = texts.length) => execTool(mk(texts), 'd10001', 'read_pages', { from, to })
  let r = run([''])
  ok('空页仍报没有文字层', r.includes('没有文字层'), r)
  r = run(['文'.repeat(3500)])
  ok('3500 字完整返回', r.includes('文'.repeat(3500)) && !r.includes('已截断') && !r.includes('文'.repeat(3501)), String(r.length))
  for (const n of [3501, 8999, 9000, 9001]) {
    r = run(['文'.repeat(n)])
    ok(`${n} 字返回 3500 字并标明截断`, r.includes('文'.repeat(3500)) && !r.includes('文'.repeat(3501)) && r.includes('已截断') && r.includes(`本页共 ${n} 字`), String(r.length))
  }
  r = run(['短页内容', '文'.repeat(9001), '第三页内容'])
  ok('短、超长、短：保留第三页', r.includes('[第1页]') && r.includes('[第2页]') && r.includes('[第3页]') && r.includes('第三页内容'), r.slice(0, 120))
  ok('短、超长、短：超长页标明截断', r.includes('第 2 页文字过长') && r.includes('本页共 9001 字'), r.slice(0, 120))
  r = run(['', '文'.repeat(9001), ''])
  ok('空白、超长、空白：有正文而非“没有文字层”整句', r.includes('第 2 页文字过长') && r.includes('第 1、3 页没有文字层'), r.slice(0, 160))
  r = run(['', '', ''])
  ok('全空白报没有文字层', r.includes('没有文字层') && !r.includes('[第'), r)
  r = run(['正文'], 5, 6)
  ok('页码不存在提示正确', r.includes('没有第 5–6 页') && r.includes('共 1 页'), r)
  r = run(['文'.repeat(3500), '文'.repeat(3500), '文'.repeat(3500)], 1, 3)
  ok('三页都超长时第三页按剩余预算截断并标明', r.includes('[第3页]') && r.includes('第 3 页文字过长') && r.includes('仅显示前'), r.slice(-200))
} catch (e) {
  ok('10 异常：' + (e?.message || e), false, e?.stack)
}

/* ================= 11 知识库 ================= */
console.log('\n=== 11 知识库：为文档/组勾选参考资料 ===')
try {
  for (const d of await store.listDocs()) await store.deleteDoc(d.id)
  const t1 = 'a11001'
  const t2 = 'a11002'
  const s1 = 'a11003'
  const s2 = 'a11004'
  const t3 = 'a11005'
  for (const id of [t1, t2, s1, s2, t3]) {
    await saveDoc(id, '知识库文档-' + id, { pages: [{ no: 1, text: '知识库正文 ' + id }] })
  }
  const kg = await store.createGroup('知识库目标组', [t1, t2])
  await store.updateTree(t1, (tree) => {
    tree.nodes.b11001 = { id: 'b11001', docId: t1, question: '组树问题', answer: '组树回答', createdAt: 1 }
    return tree
  })

  const r1 = await store.setKnowledge(t1, [s1, s2])
  ok('为组设置知识库时返回全部组内目标', r1.targetIds.length === 2 && r1.targetIds.includes(t1) && r1.targetIds.includes(t2), JSON.stringify(r1))
  const d1 = await store.getDoc(t1)
  const d2 = await store.getDoc(t2)
  const src1 = await store.getDoc(s1)
  ok('组内所有文档写入同一知识库列表', d1.knowledge.length === 2 && d1.knowledge.includes(s1) && d1.knowledge.includes(s2) && d2.knowledge.length === 2, JSON.stringify({ d1: d1.knowledge, d2: d2.knowledge }))
  ok('被参考文档仍是普通文档且自己的知识库为空', src1 && src1.knowledge === undefined && (await store.listDocs()).filter((d) => [s1, s2].includes(d.id)).every((d) => d.groupId === null))
  ok('设置知识库不拆组也不合并源文档提问树', (await store.listGroups()).some((g) => g.id === kg.id) && Boolean((await store.getTree(t1)).nodes.b11001) && !(await store.getTree(s1)).nodes.b11001)

  const rself = await store.setKnowledge(t3, [t3, t1, s1])
  ok('知识库排除目标自身，允许引用其他文档', rself.knowledge.length === 2 && rself.knowledge.includes(t1) && rself.knowledge.includes(s1) && !rself.knowledge.includes(t3), JSON.stringify(rself))
  const t3doc = await store.getDoc(t3)
  const s1doc = await store.getDoc(s1)
  const msgs = buildAskMessages({
    doc: t3doc,
    docs: [t3doc],
    tree: { nodes: {} },
    node: { docId: t3doc.id, question: '查知识库', anchor: { kind: 'doc', page: 1, quote: '' } },
    knowledgeDocs: [s1doc]
  })
  const prompt = JSON.stringify(msgs)
  ok('提示词列出知识库标题与检索说明', prompt.includes('【知识库') && prompt.includes('《知识库文档-' + s1 + '》') && prompt.includes('search_docs'), prompt.slice(0, 400))
  ok('知识库没有混入当前文档组', !prompt.includes('【文档组（'))

  const rremove = await store.removeKnowledgeSource(t2, s1)
  const d1b = await store.getDoc(t1)
  const d2b = await store.getDoc(t2)
  ok('从组知识库移出一个来源时组内成员同步', rremove.knowledge.length === 1 && rremove.knowledge[0] === s2 && d1b.knowledge[0] === s2 && d2b.knowledge[0] === s2, JSON.stringify({ r: rremove.knowledge, d1: d1b.knowledge, d2: d2b.knowledge }))

  await store.clearKnowledge(t3)
  const t3b = await store.getDoc(t3)
  ok('可以清空单个文档的知识库', Array.isArray(t3b.knowledge) && t3b.knowledge.length === 0)

  await store.deleteDoc(s2)
  const d1c = await store.getDoc(t1)
  const d2c = await store.getDoc(t2)
  ok('彻底删除被参考文档时从所有知识库同步移除', d1c.knowledge.length === 0 && d2c.knowledge.length === 0, JSON.stringify({ d1: d1c.knowledge, d2: d2c.knowledge }))
} catch (e) {
  ok('11 异常：' + (e?.message || e), false, e?.stack)
}

/* ================= 12 知识库 OCR ================= */
console.log('\n=== 12 知识库扫描页 OCR 写回 ===')
try {
  await setCfg({ pageImage: 'never', apiFormat: 'openai', baseUrl: 'https://api.deepseek.com/v1' })
  const ocrId = 'a12001'
  const targetId = 'a12002'
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  await store.saveFile(ocrId, '.png', png)
  await store.saveDoc({
    id: ocrId,
    title: '扫描知识库',
    kind: 'image',
    ext: '.png',
    pages: [{ no: 1, text: '' }],
    summary: '扫描摘要',
    hash: 'h-ocr-a12001',
    hidden: false,
    bytes: png.length,
    createdAt: Date.now(),
    updatedAt: Date.now()
  })
  await saveDoc(targetId, 'OCR 目标文档', { pages: [{ no: 1, text: '目标正文' }] })
  await store.setKnowledge(targetId, [ocrId])
  const origFetch = globalThis.fetch
  let ocrCalls = 0
  globalThis.fetch = async () => {
    ocrCalls++
    return new Response(JSON.stringify({ choices: [{ message: { content: 'OCR识别出的扫描页文字，足够长用于检索验证。' } }] }), {
      headers: { 'content-type': 'application/json' }
    })
  }
  try {
    ensureKnowledgeOcr([ocrId])
    let doc
    for (let i = 0; i < 150; i++) {
      doc = await store.getDoc(ocrId)
      if (doc?.pages?.[0]?.ocr) break
      await new Promise((r) => setTimeout(r, 20))
    }
    ok('知识库扫描图片会自动 OCR', doc?.pages?.[0]?.ocr === true && String(doc.pages[0].text).includes('OCR识别出的扫描页文字'), JSON.stringify(doc?.pages?.[0]))
    ok('OCR 只调用一次模型', ocrCalls === 1, String(ocrCalls))
    ok('OCR 状态可查询', getOcrStatus().some((x) => x.docId === ocrId && x.status === 'done'), JSON.stringify(getOcrStatus()))
  } finally {
    globalThis.fetch = origFetch
  }
  await store.clearKnowledge(targetId)
} catch (e) {
  ok('12 异常：' + (e?.message || e), false, e?.stack)
}

// v207：检索歧义、配置回退与知识库任务生命周期。
{
  const docs = ['化学笔记', '化学', 'Chapter 10', 'Chapter 1'].map((title, i) =>
    ({ id: 'e0000' + i, title, pages: [{no: 1, text: 'source-' + i}] }))
  const read = doc => execTool(docs, docs[0].id, 'read_page', {doc, page: 1})
  ok('完整标题优先于子串', read('化学').includes('source-1') && read('chapter 1').includes('source-3'))
  ok('唯一关键词和 ID 均可定位', read('笔记').includes('source-0') && read('e00002').includes('source-2'))
  ok('歧义和未命中都不能读取默认文档', ['Chapter', 'missing'].every(doc =>
    ['read_page','read_pages','search_docs'].every(tool =>
      execTool(docs, docs[0].id, tool, {doc, page:1, from:1, query:'source'}).includes('list_docs'))))
  docs.push({...docs[1], id:'e00005'})
  ok('重名必须消歧', read('化学').includes('list_docs') && read('e00001').includes('source-1'))
}

{
  const real = globalThis.fetch
  const { setConfig } = await import('../lib/routes/state.mjs')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  const calls = []
  let release
  const gate = new Promise(resolve => { release = resolve })
  const until = async fn => {
    for (let i=0;i<200;i++) {
      if (fn()) return true
      await new Promise(r => setTimeout(r,10))
    }
    return false
  }
  try {
    await writeFile(join(DATA, 'config.json'), JSON.stringify({model:'primary',apiKey:'mock', baseUrl:'http://127.0.0.1:1',apiFormat:'openai'}))
    globalThis.fetch = async (_, opts) => {
      calls.push(JSON.parse(opts.body).model)
      if (calls.length === 4) await gate
      return Response.json({choices:[{message:{content:'短文本'}}]})
    }
    const r = await invoke(importDoc, {raw:png,headers:{'x-filename':'short-ocr.png','content-type':'image/png'}})
    const short = r.json.doc.id
    ok('未配置视觉模型时实际使用主模型', calls[0] === 'primary')
    await invoke(setConfig,{body:{visionModel:'custom'}})
    await llm.ocrImage('data:image/png;base64,'+png.toString('base64'))
    await invoke(setConfig,{body:{visionModel:''}})
    await llm.ocrImage('data:image/png;base64,'+png.toString('base64'))
    ok('可覆盖或清空视觉模型', calls[1]==='custom' && calls[2]==='primary')
    const [a,b,c,d,e] = ['fc0001','fc0002','fc0003','fc0004','fc0005']
    for(const id of [a,b]) await saveDoc(id,id)
    for(const id of [c,d,e]) {
      await saveDoc(id,id,{kind:'image',ext:'.png',pages:[{no:1,text:''}]})
      await store.saveFile(id,'.png',png)
    }
    await store.setKnowledge(a,[short,c,d,e])
    await store.setKnowledge(b,[e])
    await invoke(setConfig,{body:{knowledgeOcr:false}})
    const pending = ids => getOcrStatus().some(t => ids.includes(t.docId) && ['running','queued'].includes(t.status))
    await ensureKnowledgeOcr([c,d,e])
    ok('关闭自动 OCR 不排队', !pending([c,d,e]))
    await invoke(setConfig,{body:{knowledgeOcr:true}})
    await ensureKnowledgeOcr([short,c,d,e])
    ok('已识别短图片跳过，首个扫描任务开始', await until(()=>calls.length===4) && !pending([short]))
    await store.clearKnowledge(a)
    release()
    const finished = await until(()=>!pending([c,d,e]))
    ok('取消后丢弃在途结果，跳过未开始的来源',finished && calls.length===5 &&
      !(await store.getDoc(c)).pages[0].ocr && !(await store.getDoc(d)).pages[0].ocr)
    ok('仍被其他目标引用的来源继续识别',(await store.getDoc(e)).pages[0].text==='短文本')
  } finally {
    release()
    globalThis.fetch=real
  }
}

await rm(DATA, { recursive: true, force: true }).catch(() => {})
console.log(`\n=== v204 API/存储测试结果 ===\n通过 ${pass} 项，失败 ${fails.length} 项`)
if (fails.length) {
  console.log(fails.join('\n'))
  process.exitCode = 1
}
