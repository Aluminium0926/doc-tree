// 真实路由、模型协议解析和磁盘存储。只替换上游 fetch，精确控制写入顺序。
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'

const dir = await mkdtemp(join(tmpdir(), 'dt-tree-'))
process.env.DOCTREE_DATA = dir
after(() => rm(dir, { recursive: true, force: true }))
const store = await import('../lib/store.mjs')
const { ask, resume, deleteNode } = await import('../lib/routes/ask.mjs')
const { shortenNode } = await import('../lib/routes/nodes.mjs')
const { SHORT_VERSION } = await import('../lib/services/shorten.mjs')
await writeFile(join(dir, 'config.json'), JSON.stringify({
  baseUrl: 'https://model.invalid/v1', apiKey: 'mock', model: 'mock', apiFormat: 'openai'
}))

async function invoke(route, body) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))])
  req.headers = { 'content-type': 'application/json', 'x-doctree-client': 'test' }
  let text = ''
  const res = new Writable({ write(chunk, enc, cb) { text += chunk; cb() } })
  res.writeHead = code => { res.statusCode = code }
  await route({ req, res })
  assert.equal(res.statusCode, 200, text)
  if (text.startsWith('{')) return JSON.parse(text)
  const events = text.split('\n').filter(s => s.startsWith('data: ')).map(s => JSON.parse(s.slice(6)))
  assert.equal(events.some(e => e.type === 'error'), false, text)
  return events.find(e => e.type === 'done')?.node
}

const docId = 'aaaaaa', nodeId = '111111', title = '动量守恒'
const cases = {
  ask: '提问期间为另一节点生成的标题不会丢失',
  resume: '续写期间为当前节点生成的标题同时保留在磁盘和完成事件中',
  delete: '回答完成不会恢复已删除的节点或覆盖其它标题'
}
for (const [mode, name] of Object.entries(cases)) {
  test(name, async t => {
    await store.saveDoc({ id: docId, title: '物理', summary: '力学', kind: 'txt', pages: [{ no: 1, text: '动量' }] })
    const old = { id: nodeId, docId, question: '什么是动量守恒？', answer: '已有', anchor: { page: 1 }, stopped: true }
    await store.saveTree(docId, { nodes: { [nodeId]: old } })
    let mid, active
    t.mock.method(globalThis, 'fetch', async (url, opts) => {
      if (!JSON.parse(opts.body).stream) return Response.json({ choices: [{ message: { content: title } }] })
      // 此时 runAsk 已经读取树，等另一个请求完成后才返回回答。
      const nodes = (await store.getTree(docId)).nodes
      active = mode === 'resume' ? nodeId : Object.keys(nodes).find(k => k !== nodeId)
      await invoke(shortenNode, { docId, nodeId })
      mid = (await store.getTree(docId)).nodes[nodeId]
      if (mode === 'delete') await invoke(deleteNode, { docId, nodeId: active })
      const chunk = { choices: [{ delta: { content: '新回答' }, finish_reason: 'stop' }] }
      return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', {
        headers: { 'content-type': 'text/event-stream' }
      })
    })
    const done = await invoke(mode === 'resume' ? resume : ask, { docId, nodeId, question: '继续解释' })
    assert.ok(active)
    assert.equal(mid.short, title)
    assert.equal(mid.shortV, SHORT_VERSION)
    const { nodes } = await store.getTree(docId)
    if (mode === 'delete') assert.equal(nodes[active], undefined)
    else {
      assert.equal(nodes[active].answer, (mode === 'resume' ? '已有' : '') + '新回答')
      assert.equal(nodes[active].stopped, undefined)
      assert.equal(done.answer, nodes[active].answer)
    }
    assert.equal(nodes[nodeId].short, title)
    assert.equal(nodes[nodeId].shortV, SHORT_VERSION)
    if (mode === 'resume') assert.equal(done.short, title)
    assert.equal((await invoke(shortenNode, { docId, nodeId })).cached, true)
  })
}

test('同组不同文档的并发修改共享一条写入队列', async () => {
  const ids = ['bbbbbb', 'cccccc']
  await store.createGroup('共享树', ids)
  await Promise.all(ids.map(id => store.updateTree(id, tree => {
    tree.nodes[id] = { id, short: title, shortV: SHORT_VERSION }
    return tree
  })))
  for (const id of ids) assert.deepEqual(Object.keys((await store.getTree(id)).nodes).sort(), ids)
})
