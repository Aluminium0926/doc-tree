// 本地存储：data/docs/<id>.json、data/trees/<id>.json、data/files/<id><ext>
// 组：data/groups.json，组内文档共用 data/trees/group-<groupId>.json
//
// v153 起：所有写入都是「写临时文件 → rename」的原子替换；
// 读到损坏的 JSON 不再静默当成空数据（那会让下一次保存把原文件覆盖成空），
// 而是把坏文件改名成 .corrupt-<时间戳> 备份，并抛出 CorruptData 让上层报错。
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { assertDocId, assertGroupId, Conflict, CorruptData, NotFound } from './ids.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DATA = process.env.DOCTREE_DATA || path.join(root, 'data')
const DOCS = path.join(DATA, 'docs')
const TREES = path.join(DATA, 'trees')
const FILES = path.join(DATA, 'files')
const GROUPS = path.join(DATA, 'groups.json')
const FLAGS = path.join(DATA, 'flags.json')

export const SCHEMA = 2
export { DATA }

export async function ensureDirs() {
  for (const d of [DATA, DOCS, TREES, FILES]) await fsp.mkdir(d, { recursive: true })
}

/* 所有树/分组写入与文档写入串行化：同一条队列保证跨文件操作不会互相覆盖。
 * 组操作需要同时改动 groups.json 和多棵树，不能只靠单棵树各自的锁。 */
const writeLocks = new Map()
function withWriteLock(key, fn) {
  const prev = writeLocks.get(key) || Promise.resolve()
  const run = prev.catch(() => {}).then(fn)
  const tail = run.catch(() => {})
  writeLocks.set(key, tail)
  return run.finally(() => {
    if (writeLocks.get(key) === tail) writeLocks.delete(key)
  })
}
const withTreeLock = (fn) => withWriteLock('store:trees-groups', fn)
const withDocLock = (id, fn) => withWriteLock('store:doc:' + id, fn)

export const filesDir = FILES

export function filePath(id, ext) {
  assertDocId(id)
  if (!/^\.[a-z0-9]{1,8}$/i.test(String(ext || ''))) throw new NotFound('文件类型异常')
  return path.join(FILES, id + ext)
}

export async function saveFile(id, ext, buf) {
  await ensureDirs()
  await atomicWrite(filePath(id, ext), buf)
}

export async function deleteFile(id, ext) {
  try {
    await fsp.rm(filePath(id, ext), { force: true })
  } catch {}
}

/* ---------------- 原子写 / 损坏隔离 ---------------- */

async function atomicWrite(file, data) {
  const dir = path.dirname(file)
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`)
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8')
  const fh = await fsp.open(tmp, 'w')
  try {
    await fh.writeFile(buf)
    await fh.sync() // 尽量把数据落盘，再换名
  } finally {
    await fh.close()
  }
  // Windows 上 rename 偶发 EPERM/EBUSY（杀毒/索引/另一个句柄刚关），退避重试几次
  let lastErr = null
  for (let i = 0; i < 5; i++) {
    try {
      await fsp.rename(tmp, file)
      return
    } catch (e) {
      lastErr = e
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) break
      await new Promise((r) => setTimeout(r, 30 * (i + 1)))
    }
  }
  await fsp.rm(tmp, { force: true }).catch(() => {})
  throw lastErr
}

async function quarantine(file, err) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '')
  const bad = `${file}.corrupt-${stamp}`
  try {
    await fsp.rename(file, bad)
  } catch {}
  console.error(`[store] 数据损坏，已备份为 ${path.basename(bad)}：`, err && err.message)
  return bad
}

async function readJsonFile(file, { fallback = null } = {}) {
  let raw
  try {
    raw = await fsp.readFile(file, 'utf8')
  } catch (e) {
    if (e.code === 'ENOENT') return fallback
    throw e
  }
  try {
    const j = JSON.parse(raw)
    if (!j || typeof j !== 'object') throw new Error('不是对象')
    return j
  } catch (e) {
    const bad = await quarantine(file, e)
    throw new CorruptData(`数据文件损坏（已备份为 ${path.basename(bad)}）`, file)
  }
}

/* ---------------- 组 ---------------- */

export async function listGroups() {
  const j = await readJsonFile(GROUPS, { fallback: { groups: [] } })
  return Array.isArray(j.groups) ? j.groups : []
}

async function saveGroups(groups) {
  await ensureDirs()
  await atomicWrite(GROUPS, JSON.stringify({ schema: SCHEMA, groups }))
}

export async function getGroup(id) {
  if (!/^[0-9a-f]{6,32}$/.test(String(id || ''))) return null
  return (await listGroups()).find((g) => g.id === id) || null
}

export async function groupOfDoc(docId) {
  if (!/^[0-9a-f]{6,32}$/.test(String(docId || ''))) return null
  return (await listGroups()).find((g) => (g.docIds || []).includes(docId)) || null
}

function groupTreePath(id) {
  assertGroupId(id)
  return path.join(TREES, `group-${id}.json`)
}

function standaloneTreePath(docId) {
  assertDocId(docId)
  return path.join(TREES, `${docId}.json`)
}

async function readTreeFile(p) {
  const t = await readJsonFile(p, { fallback: { nodes: {} } })
  if (!t.nodes || typeof t.nodes !== 'object') t.nodes = {}
  return t
}

async function writeTreeFile(p, tree) {
  await ensureDirs()
  await atomicWrite(p, JSON.stringify({ schema: SCHEMA, ...tree }))
}

async function readGroupTree(id) {
  return readTreeFile(groupTreePath(id))
}

async function readStandaloneTree(docId) {
  return readTreeFile(standaloneTreePath(docId))
}

/* 按节点 id 合并。相同 id 且内容完全一致才视为历史副本去重；
 * 同 id 内容不同说明两条分支都还在继续写，无法判断哪份更新，必须中止而不是覆盖。 */
function mergeNodeMaps(nodes, incoming) {
  for (const [id, n] of Object.entries(incoming || {})) {
    if (!(id in nodes)) nodes[id] = n
    else if (!isDeepStrictEqual(nodes[id], n)) {
      throw new Conflict(`合并失败：节点 ${id} 在两个来源中编号相同但内容不同，无法自动判断哪份更新。请先备份数据，保留原分组后再处理。`)
    }
  }
}

function treeForSingleDoc(tree, docId) {
  const all = tree?.nodes || {}
  const keep = new Set()
  for (const [id, n] of Object.entries(all)) {
    if (n?.docId !== docId) continue
    // 按映射键追溯，遇到已访问的祖先（包括环）即止。
    let key = id
    while (key && Object.hasOwn(all, key) && !keep.has(key)) {
      keep.add(key)
      key = all[key]?.parentId
    }
  }
  const nodes = {}
  for (const id of keep) nodes[id] = all[id]
  return { nodes }
}

/* 组布局提交：先写独立文档树和组树，再原子替换 groups.json，最后清理已解散组的旧树。
 * 任一步在前半段失败时，groups.json 仍指向旧布局，源数据仍可读。 */
async function commitGroupLayout({ groups, groupTrees = new Map(), deleteGroupIds = [], docTrees = new Map() }) {
  for (const [docId, tree] of docTrees) await writeTreeFile(standaloneTreePath(docId), tree)
  for (const [groupId, tree] of groupTrees) await writeTreeFile(groupTreePath(groupId), tree)
  await saveGroups(groups)
  for (const groupId of deleteGroupIds) await fsp.rm(groupTreePath(groupId), { force: true })
}

export async function createGroup(name, docIds) {
  const ids = [...new Set(docIds)]
  ids.forEach(assertDocId)
  return withTreeLock(async () => {
    const groups = await listGroups()
    const id = crypto.randomUUID().slice(0, 8)
    const nodes = {}
    const treeCache = new Map()
    const readG = async (gid) => {
      if (!treeCache.has(gid)) treeCache.set(gid, await readGroupTree(gid))
      return treeCache.get(gid)
    }
    const selected = new Set(ids)
    const fromGroups = new Set()
    // 迁移来源组：全部成员迁走时完整迁移当前有效组树一次；
    // 只迁走部分成员时，只带该成员的节点分支和必要祖先，不要按旧独立树重新导入。
    for (const g of groups) {
      const members = g.docIds || []
      const moving = members.filter((d) => selected.has(d))
      if (!moving.length) continue
      for (const docId of moving) fromGroups.add(docId)
      const tree = await readG(g.id)
      if (moving.length === members.length) mergeNodeMaps(nodes, tree.nodes)
      else for (const docId of moving) mergeNodeMaps(nodes, treeForSingleDoc(tree, docId).nodes)
    }
    for (const docId of ids) {
      if (fromGroups.has(docId)) continue
      mergeNodeMaps(nodes, (await readStandaloneTree(docId)).nodes)
    }

    const docTrees = new Map()
    const deleteGroupIds = []
    for (const g of groups) {
      if (!(g.docIds || []).some((d) => ids.includes(d))) continue
      const remaining = (g.docIds || []).filter((d) => !ids.includes(d))
      if (remaining.length >= 2) {
        g.docIds = remaining
      } else {
        const tree = await readG(g.id)
        for (const docId of remaining) docTrees.set(docId, tree)
        deleteGroupIds.push(g.id)
      }
    }
    const nextGroups = groups.filter((g) => !deleteGroupIds.includes(g.id))
    const group = { id, name: name || `组 ${nextGroups.length + 1}`, docIds: ids, createdAt: Date.now() }
    nextGroups.push(group)
    await commitGroupLayout({
      groups: nextGroups,
      groupTrees: new Map([[id, { nodes }]]),
      deleteGroupIds,
      docTrees
    })
    return group
  })
}

export async function updateGroup(id, { name, add = [], remove = [] } = {}) {
  assertGroupId(id)
  add.forEach(assertDocId)
  remove.forEach(assertDocId)
  const addIds = [...new Set(add)]
  const removeIds = [...new Set(remove)]
  return withTreeLock(async () => {
    const groups = await listGroups()
    const g = groups.find((x) => x.id === id)
    if (!g) return null
    if (typeof name === 'string' && name.trim()) g.name = name.trim()

    const tree = await readGroupTree(id)
    const docTrees = new Map()
    const groupTrees = new Map()
    const deleteGroupIds = []
    const touchedOtherIds = new Set()
    const otherTrees = new Map()

    // 移出成员：当前组树先做一份不可变快照，再复制给被移出的文档。
    // 后面 add 合并会原地修改 tree，绝不能把同一个对象引用留给移出成员。
    const removedSnapshot = removeIds.some((d) => (g.docIds || []).includes(d)) ? structuredClone(tree) : null
    for (const docId of removeIds) {
      if (!(g.docIds || []).includes(docId)) continue
      docTrees.set(docId, removedSnapshot)
    }
    g.docIds = (g.docIds || []).filter((d) => !removeIds.includes(d))

    // 同一 ID 同时传入 remove 和 add：移出优先，避免成员关系来回翻转。
    // 加入成员：独立文档导入自己的树；从别的组转来按来源组计算迁移集合：
    // 全部成员迁走则完整迁移有效组树一次，部分迁移只带各自节点分支。
    const addEligible = addIds.filter((d) => !removeIds.includes(d))
    const otherAdds = new Map()
    const standaloneAdds = []
    for (const docId of addEligible) {
      if ((g.docIds || []).includes(docId)) continue
      const other = groups.find((x) => x.id !== id && (x.docIds || []).includes(docId))
      if (other) {
        if (!otherAdds.has(other.id)) {
          const otherTree = await readGroupTree(other.id)
          otherTrees.set(other.id, otherTree)
          otherAdds.set(other.id, { group: other, tree: otherTree, docs: [] })
        }
        otherAdds.get(other.id).docs.push(docId)
      } else {
        standaloneAdds.push(docId)
      }
    }

    // 先把树合并完（冲突时直接抛出，磁盘不落任何成员变化）。
    for (const info of otherAdds.values()) {
      const members = info.group.docIds || []
      if (info.docs.length === members.length) mergeNodeMaps(tree.nodes, info.tree.nodes)
      else for (const docId of info.docs) mergeNodeMaps(tree.nodes, treeForSingleDoc(info.tree, docId).nodes)
    }
    for (const docId of standaloneAdds) mergeNodeMaps(tree.nodes, (await readStandaloneTree(docId)).nodes)

    // 合并成功后更新成员关系。
    for (const docId of standaloneAdds) if (!g.docIds.includes(docId)) g.docIds.push(docId)
    for (const info of otherAdds.values()) {
      const moving = new Set(info.docs)
      info.group.docIds = (info.group.docIds || []).filter((d) => !moving.has(d))
      for (const docId of info.docs) if (!g.docIds.includes(docId)) g.docIds.push(docId)
      touchedOtherIds.add(info.group.id)
    }

    for (const other of groups) {
      if (other.id === id || !touchedOtherIds.has(other.id)) continue
      if ((other.docIds || []).length >= 2) continue
      const oldTree = otherTrees.get(other.id)
      for (const docId of other.docIds || []) docTrees.set(docId, oldTree)
      deleteGroupIds.push(other.id)
    }

    let result = null
    if ((g.docIds || []).length >= 2) {
      groupTrees.set(id, tree)
      result = g
    } else {
      // 剩余不足两份：这个组自动解散，组树复制给留下的成员。
      for (const docId of g.docIds || []) docTrees.set(docId, tree)
      deleteGroupIds.push(id)
    }

    const nextGroups = groups.filter((x) => !deleteGroupIds.includes(x.id))
    await commitGroupLayout({ groups: nextGroups, groupTrees, deleteGroupIds, docTrees })
    return result
  })
}

export async function dissolveGroup(id) {
  assertGroupId(id)
  return withTreeLock(async () => {
    const groups = await listGroups()
    const g = groups.find((x) => x.id === id)
    if (!g) return false
    const tree = await readGroupTree(id)
    const docTrees = new Map()
    for (const docId of g.docIds || []) docTrees.set(docId, tree)
    await commitGroupLayout({
      groups: groups.filter((x) => x.id !== id),
      deleteGroupIds: [id],
      docTrees
    })
    return true
  })
}

/* ---------------- 知识库 ---------------- */
// 知识库是「某个文档 / 某个组」的参考文档列表，只保存被参考文档的 id。
// 被参考文档仍是普通文档，不合并它的提问树；如果目标是组，组内所有成员写入同一份列表。

function knowledgeIds(v) {
  return [...new Set((Array.isArray(v) ? v : []).filter((x) => typeof x === 'string' && /^[0-9a-f]{6,32}$/.test(x)))]
}

async function writeTargetKnowledge(docId, sourceIds, groups) {
  const group = groups.find((g) => (g.docIds || []).includes(docId)) || null
  const targets = group ? [...new Set(group.docIds || [])] : [docId]
  const targetSet = new Set(targets)
  const valid = []
  for (const id of knowledgeIds(sourceIds)) {
    if (targetSet.has(id)) continue
    if (await getDoc(id).catch(() => null)) valid.push(id)
  }
  for (const id of targets) {
    await updateDoc(id, (doc) => {
      if (!doc) return null
      doc.knowledge = valid.slice()
      return doc
    })
  }
  return { targetIds: targets, knowledge: valid }
}

export async function setKnowledge(docId, sourceIds) {
  assertDocId(docId)
  return withTreeLock(async () => {
    if (!(await getDoc(docId))) return null
    return writeTargetKnowledge(docId, sourceIds, await listGroups())
  })
}

export async function removeKnowledgeSource(docId, sourceId) {
  assertDocId(docId)
  assertDocId(sourceId)
  return withTreeLock(async () => {
    if (!(await getDoc(docId))) return null
    const groups = await listGroups()
    const group = groups.find((g) => (g.docIds || []).includes(docId)) || null
    const targets = group ? group.docIds || [] : [docId]
    const current = []
    for (const id of targets) {
      const doc = await getDoc(id).catch(() => null)
      for (const source of knowledgeIds(doc?.knowledge)) if (!current.includes(source)) current.push(source)
    }
    return writeTargetKnowledge(docId, current.filter((x) => x !== sourceId), groups)
  })
}

export async function clearKnowledge(docId) {
  assertDocId(docId)
  return withTreeLock(async () => {
    if (!(await getDoc(docId))) return null
    return writeTargetKnowledge(docId, [], await listGroups())
  })
}

/* ---------------- flags ---------------- */

export async function getFlags() {
  return readJsonFile(FLAGS, { fallback: {} })
}

export async function setFlags(patch) {
  const cur = await getFlags()
  const next = { ...cur, ...patch }
  await ensureDirs()
  await atomicWrite(FLAGS, JSON.stringify(next))
  return next
}

/* ---------------- 文档 ---------------- */

export async function listDocs() {
  await ensureDirs()
  const names = await fsp.readdir(DOCS)
  const groups = await listGroups()
  const groupOf = new Map()
  for (const g of groups) for (const d of g.docIds || []) groupOf.set(d, g.id)
  const out = []
  for (const n of names) {
    if (!n.endsWith('.json') || n.startsWith('.')) continue
    let d
    try {
      d = await readJsonFile(path.join(DOCS, n))
    } catch {
      continue // 损坏的文档不拖垮整个列表
    }
    if (!d || !d.id) continue
    out.push({
      id: d.id,
      title: d.title,
      kind: d.kind,
      createdAt: d.createdAt,
      bytes: d.bytes,
      pages: d.pages?.length || 0,
      hash: d.hash || '',
      hidden: Boolean(d.hidden),
      knowledge: knowledgeIds(d.knowledge),
      updatedAt: d.updatedAt || d.createdAt,
      groupId: groupOf.get(d.id) || null
    })
  }
  return out.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
}

// JSON files are replaced atomically, so a changed file identity invalidates the viewer cache.
export async function docRevision(id) {
  assertDocId(id)
  try {
    const st = await fsp.stat(path.join(DOCS, id + '.json'), { bigint: true })
    return [st.ino, st.ctimeNs, st.mtimeNs, st.size].join('-')
  } catch { return null }
}

export async function getDoc(id) {
  assertDocId(id)
  return readJsonFile(path.join(DOCS, `${id}.json`), { fallback: null })
}

async function writeDocFile(doc) {
  await ensureDirs()
  const next = { ...doc, schema: SCHEMA }
  await atomicWrite(path.join(DOCS, `${next.id}.json`), JSON.stringify(next))
  return next
}

export async function saveDoc(doc) {
  assertDocId(doc?.id)
  return withDocLock(doc.id, () => writeDocFile(doc))
}

/* 文档字段的局部更新入口：读最新记录 → 修改 → 原子写，全部在同一把 doc 锁内。
 * 网络请求（摘要、指令确认）必须先完成再进入这里，不能在锁内等模型。
 * mutate 返回 null 表示放弃这次写入（比如文档已被删除或内容已更换）。 */
export async function updateDoc(id, mutate) {
  assertDocId(id)
  return withDocLock(id, async () => {
    const current = await getDoc(id)
    if (!current) return null
    const next = await mutate(current)
    if (!next) return null
    next.id = current.id
    return writeDocFile(next)
  })
}

export async function setHidden(id, hidden) {
  const saved = await updateDoc(id, (doc) => {
    doc.hidden = Boolean(hidden)
    doc.updatedAt = Date.now()
    return doc
  })
  return Boolean(saved)
}

export async function deleteDoc(id) {
  assertDocId(id)
  // 先拿树/分组锁再拿文档锁；其它写路径只拿文档锁，不会形成反向等待。
  return withTreeLock(() =>
    withDocLock(id, async () => {
      const doc = await getDoc(id)
      const groups = await listGroups()
      const docTrees = new Map()
      const deleteGroupIds = []
      let changed = false
      for (const g of groups) {
        if (!(g.docIds || []).includes(id)) continue
        changed = true
        const tree = await readGroupTree(g.id)
        g.docIds = (g.docIds || []).filter((d) => d !== id)
        if (g.docIds.length < 2) {
          for (const d of g.docIds) docTrees.set(d, tree)
          deleteGroupIds.push(g.id)
        }
      }
      if (changed) {
        await commitGroupLayout({
          groups: groups.filter((g) => !deleteGroupIds.includes(g.id)),
          deleteGroupIds,
          docTrees
        })
      }
      if (doc) await deleteFile(id, doc.ext)
      await fsp.rm(path.join(DOCS, `${id}.json`), { force: true })
      await fsp.rm(standaloneTreePath(id), { force: true })
      // 被彻底删除的文档同时从其他文档的知识库列表中移除。
      for (const meta of await listDocs()) {
        if (meta.id === id || !meta.knowledge?.includes(id)) continue
        await updateDoc(meta.id, (d) => {
          d.knowledge = knowledgeIds(d.knowledge).filter((x) => x !== id)
          return d
        })
      }
      return true
    })
  )
}

/* ---------------- 提问树（组内共用） ---------------- */

async function treePathFor(id) {
  assertDocId(id)
  const g = await groupOfDoc(id)
  return g ? groupTreePath(g.id) : standaloneTreePath(id)
}

export async function getTree(id) {
  return withTreeLock(async () => readTreeFile(await treePathFor(id)))
}

export async function saveTree(id, tree) {
  return withTreeLock(async () => writeTreeFile(await treePathFor(id), tree))
}

/* 读-改-写统一走树/分组锁：同组文档共享物理文件，组布局变化也在这把锁里。
 * 锁内重新解析物理路径，避免等待期间文档被移组后写回旧路径。 */
export async function updateTree(id, mutate) {
  assertDocId(id)
  return withTreeLock(async () => {
    const key = await treePathFor(id)
    const tree = await readTreeFile(key)
    const result = await mutate(tree)
    if (result) await writeTreeFile(key, result)
    return result
  })
}

/* 合并分组：只读取两个组的当前有效组树，按节点 id 合并后写目标组树；
 * 成功后再更新成员关系并清理来源组，绝不从文档建组前的独立树回灌。
 * 同 id 不同内容直接报冲突，避免悄悄覆盖任一分支。 */
export async function mergeGroups(fromId, toId) {
  assertGroupId(fromId)
  assertGroupId(toId)
  if (fromId === toId) return null
  return withTreeLock(async () => {
    const groups = await listGroups()
    const from = groups.find((x) => x.id === fromId)
    const to = groups.find((x) => x.id === toId)
    if (!from || !to) return null
    const fromTree = await readGroupTree(fromId)
    const toTree = await readGroupTree(toId)
    const merged = { nodes: { ...(toTree.nodes || {}) } }
    mergeNodeMaps(merged.nodes, fromTree.nodes)
    const mergedDocIds = [...new Set([...(to.docIds || []), ...(from.docIds || [])])]
    const nextTo = { ...to, docIds: mergedDocIds }
    const nextGroups = groups.filter((x) => x.id !== fromId).map((x) => (x.id === toId ? nextTo : x))
    await writeTreeFile(groupTreePath(toId), merged)
    try {
      await saveGroups(nextGroups)
    } catch (e) {
      // 成员关系没落盘，目标树恢复为合并前内容，来源组仍然可用。
      await writeTreeFile(groupTreePath(toId), toTree).catch(() => {})
      throw e
    }
    await fsp.rm(groupTreePath(fromId), { force: true })
    return nextTo
  })
}