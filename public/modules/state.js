/* 全局状态与版本常量（从 app.js 抽出，供各模块共享同一份 S） */
export const EFFORT_IDS = ['low', 'high', 'max']
export const EFFORT_LABELS = ['轻', '标准', '深度']
export const UI_VERSION = 'v209'
export const APP_VERSION = '1.5.2'
console.log('[DocTree] UI', UI_VERSION)

export const S = {
  cfg: null,
  docs: [],
  groups: [],
  ocr: [],
  groupTarget: null,
  mergeFrom: null,
  instrMode: false,
  webSearch: false,
  abort: null,
  selecting: false,
  kbTarget: null,
  selected: new Set(),
  collapsedGroups: new Set(JSON.parse(localStorage.getItem('dt:collapsedGroups') || '[]')),
  doc: null,
  views: (() => { try { return JSON.parse(localStorage.getItem('dt:views') || '{}') || {} } catch { return {} } })(),
  tree: { nodes: {} },
  pdfjs: null,
  pdf: null,
  baseScale: 1,
  zoom: Number(localStorage.getItem('dt:zoom') || 1),
  collapsed: new Set(),
  pendingAnchor: null,
  pendingParent: null,
  pendingShot: null,
  shotMode: false,
  busy: false,
  rotation: 0,
  hlMode: false,
  eraser: false,
  hlColor: '#ffe066',
  highlights: [],
  hlSaveTimer: 0,
  searchQ: '',
  matches: [],
  matchIdx: -1
}

export const RELEASES_API = 'https://api.github.com/repos/Aluminium0926/doc-tree/releases?per_page=30'
export const RELEASES_PAGE = 'https://github.com/Aluminium0926/doc-tree/releases'