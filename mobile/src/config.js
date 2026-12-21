// 移动端配置：localStorage
const KEY = 'dt:config'
const DEFAULTS = {
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: '',
  model: 'deepseek-flash',
  apiFormat: 'auto',
  visionModel: '',
  knowledgeOcr: true,
  visionBaseUrl: '',
  visionFormat: 'auto',
  visionApiKey: '',
  effort: 'high',
  temperature: 0.3,
  pageImage: 'auto'
}

export function readConfig() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') }
  } catch {
    return { ...DEFAULTS }
  }
}

export function writeConfig(patch) {
  const next = { ...readConfig(), ...patch }
  localStorage.setItem(KEY, JSON.stringify(next))
  return next
}

export function publicConfig() {
  const c = readConfig()
  return {
    baseUrl: c.baseUrl,
    model: c.model,
    apiFormat: c.apiFormat || 'auto',
    visionModel: c.visionModel,
    knowledgeOcr: c.knowledgeOcr !== false,
    visionBaseUrl: c.visionBaseUrl || '',
    visionFormat: c.visionFormat || 'auto',
    hasVisionKey: Boolean(c.visionApiKey || c.apiKey),
    pageImage: c.pageImage === 'never' || c.pageImage === 'always' ? c.pageImage : 'auto',
    effort: c.effort,
    hasKey: Boolean(c.apiKey),
    keyHint: c.apiKey ? c.apiKey.slice(0, 5) + '***' + c.apiKey.slice(-4) : ''
  }
}

export const EFFORTS = ['low', 'high', 'max']

export function thinkingParams(cfg, effort, baseUrl = cfg.baseUrl) {
  if (!/deepseek\.com/i.test(String(baseUrl || ''))) return {}
  const level = EFFORTS.includes(effort) ? effort : EFFORTS.includes(cfg.effort) ? cfg.effort : 'high'
  return { thinking: { type: 'enabled' }, reasoning_effort: level }
}
