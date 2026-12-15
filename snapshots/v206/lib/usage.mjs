// 用量事件：每次提问/续写产生独立事件 id；复制出来的追问树共享事件 id，统计时去重。
// 旧数据没有事件明细，则把 node.usage 视为一条 legacy 事件，用源节点 id 去重。
import crypto from 'node:crypto'

function n(v) {
  const x = Number(v)
  return Number.isFinite(x) && x > 0 ? x : 0
}

export function usageMetrics(u) {
  const input = n(u?.input)
  const output = n(u?.output)
  // 空历史没有发生过调用，轮数必须是 0；只有真实用量记录缺 rounds 时才按 1 次调用估算。
  const hasRecord = Boolean(u && typeof u === 'object' && Object.keys(u).length)
  return {
    input,
    output,
    cacheHit: n(u?.cacheHit),
    cacheMiss: n(u?.cacheMiss),
    total: n(u?.total) || input + output,
    rounds: hasRecord ? n(u?.rounds) || 1 : 0
  }
}

function hasUsage(u) {
  if (!u || typeof u !== 'object') return false
  const m = usageMetrics(u)
  return Boolean(m.input || m.output || m.cacheHit || m.cacheMiss || m.total)
}

function legacyEvent(node, fallbackDocId) {
  return {
    id: `legacy:${node.id || ''}`,
    at: node.createdAt || Date.now(),
    docId: node.docId || fallbackDocId || '',
    ...usageMetrics(node.usage)
  }
}

function ensureUsageEvents(node) {
  if (!node || !hasUsage(node.usage)) return
  if (Array.isArray(node.usageEvents) && node.usageEvents.length) return
  node.usageEvents = [legacyEvent(node)]
}

export function mergeUsageTotals(a, b) {
  const x = usageMetrics(a)
  const y = usageMetrics(b)
  return {
    input: x.input + y.input,
    output: x.output + y.output,
    cacheHit: x.cacheHit + y.cacheHit,
    cacheMiss: x.cacheMiss + y.cacheMiss,
    total: x.total + y.total,
    rounds: x.rounds + y.rounds
  }
}

export function appendUsage(node, usage, { docId, at = Date.now() } = {}) {
  if (!usage || !node) return null
  ensureUsageEvents(node)
  const event = {
    id: `usage-${crypto.randomUUID()}`,
    at,
    docId: docId || node.docId || '',
    ...usageMetrics(usage)
  }
  node.usageEvents = [...(Array.isArray(node.usageEvents) ? node.usageEvents : []), event]
  node.usage = mergeUsageTotals(node.usage || {}, usage)
  return node.usage
}

export function collectUsageRecords(tree, fallbackDocId) {
  const out = []
  for (const [nodeId, node] of Object.entries(tree?.nodes || {})) {
    if (!node) continue
    if (Array.isArray(node.usageEvents) && node.usageEvents.length) {
      for (const event of node.usageEvents) {
        if (!event) continue
        const m = usageMetrics(event)
        out.push({
          id: String(event.id || `legacy:${node.id || nodeId}`),
          at: Number(event.at) || node.createdAt || Date.now(),
          docId: event.docId || node.docId || fallbackDocId || '',
          ...m,
          nodeId: node.id || nodeId
        })
      }
    } else if (hasUsage(node.usage)) {
      out.push({ ...legacyEvent(node, fallbackDocId), nodeId: node.id || nodeId })
    }
  }
  return out
}
