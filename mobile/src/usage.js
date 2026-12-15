// 用量事件：复制出来的追问树共享事件 id，统计时去重。旧数据无事件时按源节点 id 视为一条 legacy 事件。
function n(v) {
  const x = Number(v)
  return Number.isFinite(x) && x > 0 ? x : 0
}

export function usageMetrics(u) {
  const input = n(u?.input)
  const output = n(u?.output)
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
    ...usageMetrics(node.usage),
    nodeId: node.id || ''
  }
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
  if (hasUsage(node.usage) && !(Array.isArray(node.usageEvents) && node.usageEvents.length)) {
    node.usageEvents = [legacyEvent(node)]
  }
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
        out.push({
          id: String(event.id || `legacy:${node.id || nodeId}`),
          at: Number(event.at) || node.createdAt || Date.now(),
          docId: event.docId || node.docId || fallbackDocId || '',
          ...usageMetrics(event),
          nodeId: node.id || nodeId
        })
      }
    } else if (hasUsage(node.usage)) {
      out.push({ ...legacyEvent(node, fallbackDocId), nodeId: node.id || nodeId })
    }
  }
  return out
}
