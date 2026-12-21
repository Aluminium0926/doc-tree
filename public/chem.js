// 化学结构 / 反应式渲染：RDKit.js MinimalLib（本地 WASM，懒加载）
const VENDOR = new URL('./vendor/', import.meta.url).href
const RDKIT_BASE = VENDOR + 'rdkit/'

let rdkitPromise = null
const molCache = new Map()
const MAX_MOL_CACHE = 200

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

function withTimeout(promise, ms, message) {
  let timer
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms)
    })
  ]).finally(() => clearTimeout(timer))
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const old = document.querySelector(`script[data-rdkit="${src}"]`)
    if (old) return resolve()
    const s = document.createElement('script')
    s.src = src
    s.dataset.rdkit = src
    s.onload = resolve
    s.onerror = () => reject(new Error('RDKit 加载失败'))
    document.head.appendChild(s)
  })
}

async function getRDKit() {
  if (!rdkitPromise) {
    rdkitPromise = (async () => {
      if (!window.initRDKitModule) await loadScript(RDKIT_BASE + 'RDKit_minimal.js')
      if (!window.initRDKitModule) throw new Error('RDKit 初始化函数不存在')
      return await withTimeout(
        window.initRDKitModule({ locateFile: (f) => RDKIT_BASE + f }),
        20000,
        'RDKit 初始化超时'
      )
    })().catch((e) => {
      rdkitPromise = null
      throw e
    })
  }
  return rdkitPromise
}

function safeSvg(svg) {
  return String(svg || '')
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\son\w+\s*=\s*"[^"]*"/gi, '')
    .replace(/\son\w+\s*=\s*'[^']*'/gi, '')
}

function normalizeSmiles(s) {
  return String(s || '')
    .replace(/\[N\+\]#N(?=[A-Za-z\[\(])/g, 'N#[N+]')
    .replace(/\[N\+\]#N-/g, 'N#[N+]-')
}

function looksLikeSmiles(s) {
  const x = String(s || '').trim()
  if (!x) return false
  if (x.includes('>>') || x.includes('>')) return true
  if (/[,\s]/.test(x)) return false
  if (/^[A-Za-z][a-z]{2,}$/.test(x)) return false
  if (/[\[\]=#()]/.test(x)) return true
  if (/[cnops][0-9]/.test(x)) return true
  return /^[A-Za-z0-9@+\-\[\]()=#\\/.]+$/.test(x) && /^[A-Z]/.test(x) && !/^[A-Z][a-z]{2,}/.test(x)
}

function splitParts(s) {
  return String(s || '')
    .split(/[+,;\n]/)
    .map((x) => x.trim())
    .filter(Boolean)
}

function cleanConditions(s) {
  let x = String(s || '')
  // 去掉括号里的机理/位置说明
  x = x.replace(/\([^)]*(?:coupling|position|regio|mechanism|attack|favou?red|ortho|para|meta)[^)]*\)/gi, '')
  // 去掉 ortho/para/meta 相关的解释性分句
  x = x.replace(/[^,;，；]*\b(?:ortho|para|meta)\b[^,;，；]*/gi, '')
  x = x.replace(/\s*->\s*[^,;，；]+/g, '')
  x = x.replace(/\s{2,}/g, ' ').replace(/\s+([,;，；])/g, '$1').replace(/\s*[,;，；]\s*(?=[,;，；]|$)/g, '').trim()
  return x.replace(/^[,;，；\s]+|[,;，；\s]+$/g, '')
}

function parseBlock(kind, raw) {
  const meta = {}
  const body = []
  const rowLines = []
  const isFischer = kind === 'fischer'
  for (const line of String(raw || '').split(/\r?\n/)) {
    const m = line.match(
      /^(label|name|conditions?|reaction|smiles|style|chain|top|bottom|wedges|rows?|reactants?|educts?|substrates?|products?|reagents?)\s*[:：]\s*(.*)$/i
    )
    if (!m) {
      // fischer 块里，形如 “H | OH” 的正文行就是一行投影
      if (isFischer && line.includes('|')) rowLines.push(line)
      else body.push(line)
      continue
    }
    const key = m[1].toLowerCase()
    if (key === 'row' || key === 'rows') rowLines.push(m[2])
    else meta[key] = m[2].trim()
  }

  // Fischer 投影：逐行 “左 | 右”；没有 rows 时退回楔形（阶段 2 再做自动推导）
  let fischer = null
  if (isFischer) {
    const rows = rowLines
      .map((line) => String(line).trim())
      .filter(Boolean)
      .map((line) => {
        const [left, right] = line.split('|')
        return { left: (left || '').trim(), right: (right || '').trim() }
      })
    fischer = {
      rows,
      top: String(meta.top || '').trim(),
      bottom: String(meta.bottom || '').trim(),
      chain: String(meta.chain || '').trim(),
      wedges: /^(on|1|yes|true)$/i.test(String(meta.wedges || '').trim())
    }
  }
  const style = isFischer ? 'fischer' : String(meta.style || '').trim().toLowerCase()

  let source = ''
  let conditions = cleanConditions(meta.condition || meta.conditions || '')
  let reagents = String(meta.reagents || meta.reagent || '').trim()

  if (kind === 'reaction') {
    source = meta.reaction || ''
    if (!source && meta.reactants) {
      const left = splitParts(meta.reactants)
      const right = splitParts(meta.products || meta.product)
      let agents = ''
      if (reagents && looksLikeSmiles(reagents)) {
        agents = reagents
        reagents = ''
      }
      if (left.length && right.length) source = left.join('.') + '>' + agents + '>' + right.join('.')
    }
    if (!source) {
      const joined = body.join('\n')
      const m = joined.match(/reactants?\s*[:：]\s*(.+)/i)
      if (m) {
        const left = splitParts(m[1])
        const pm = joined.match(/products?\s*[:：]\s*(.+)/i)
        const rm = joined.match(/reagents?\s*[:：]\s*(.+)/i)
        if (left.length && pm) {
          let agents = (rm?.[1] || '').trim()
          if (agents && looksLikeSmiles(agents)) {
            // keep as structural agent
          } else {
            if (!reagents) reagents = agents
            agents = ''
          }
          source = left.join('.') + '>' + agents + '>' + splitParts(pm[1]).join('.')
        }
      }
    }
  } else {
    // 模型偶尔会把反应写进 ```smiles 块（只有 reaction: 行），这里也认
    source = meta.smiles || meta.reaction || body.join(' ')
  }

  if (!source) source = body.join(' ')
  source = normalizeSmiles(source).replace(/\s+/g, '').trim()
  return {
    source,
    label: meta.label || meta.name || '',
    conditions,
    reagents,
    style: style || 'wedge',
    fischer
  }
}

function molPoints(molblock) {
  try {
    const lines = String(molblock || '').split(/\r?\n/)
    if (lines.length < 5) return null
    const n = Number(lines[3].trim().split(/\s+/)[0])
    if (!n) return null
    const pts = []
    for (let i = 0; i < n; i++) {
      const p = lines[4 + i].trim().split(/\s+/)
      const x = Number(p[0])
      const y = Number(p[1])
      if (Number.isFinite(x) && Number.isFinite(y)) pts.push([x, y])
    }
    return pts.length >= 2 ? pts : null
  } catch {
    return null
  }
}

// 主惯性轴（PCA）角度：长轴方向
function principalAngleDeg(pts) {
  if (!pts || pts.length < 3) return 0
  const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length
  const my = pts.reduce((s, p) => s + p[1], 0) / pts.length
  let sxx = 0
  let syy = 0
  let sxy = 0
  for (const [x, y] of pts) {
    const dx = x - mx
    const dy = y - my
    sxx += dx * dx
    syy += dy * dy
    sxy += dx * dy
  }
  const deg = (0.5 * Math.atan2(2 * sxy, sxx - syy) * 180) / Math.PI
  return Number.isFinite(deg) ? Math.max(-90, Math.min(90, deg)) : 0
}

/*
 * “横平竖直”吸附角
 * ----------------
 * RDKit 默认布局会给整张图一个随机倾角（比如甲基橙是 -8.6°），所有键都跟着歪，
 * 看起来就是“图没摆正”。这里在 [-45°, 45°] 里搜索一个旋转量 r，让代价最小：
 *
 *   cost(r) = 所有键偏离最近水平/垂直的平均角度  +  主轴偏离水平的平均角度
 *
 * 两项等权：
 * - 第一项保证“键尽量横平竖直”（苯环吸成上下两条水平键）；
 * - 第二项防止把锯齿链（键角 ±30°）硬拧成阶梯形 —— 那种情况主轴本已水平，第二项会把 r 拉回 0。
 * 旋转 90° 不破坏“轴对齐”，所以后续只用 {r, r+90} 两个候选，再挑更横的那个。
 */
function molBonds(molblock, pts) {
  try {
    const lines = String(molblock || '').split(/\r?\n/)
    const counts = lines[3].trim().split(/\s+/)
    const na = Number(counts[0])
    const nb = Number(counts[1])
    if (!na || !nb) return []
    const bonds = []
    for (let i = 0; i < nb; i++) {
      const p = lines[4 + na + i].trim().split(/\s+/)
      const a = Number(p[0]) - 1
      const b = Number(p[1]) - 1
      if (Number.isInteger(a) && Number.isInteger(b) && pts[a] && pts[b]) bonds.push([a, b])
    }
    return bonds
  } catch {
    return []
  }
}

function snapAngleDeg(pts, bonds) {
  if (!pts || !bonds || bonds.length < 1) return 0
  const angles = []
  for (const [i, j] of bonds) {
    const dx = pts[j][0] - pts[i][0]
    const dy = pts[j][1] - pts[i][1]
    if (!dx && !dy) continue
    angles.push((Math.atan2(dy, dx) * 180) / Math.PI)
  }
  if (!angles.length) return 0
  const pca = principalAngleDeg(pts)
  const axisDev = (deg) => {
    const t = ((deg % 90) + 90) % 90
    return Math.min(t, 90 - t)
  }
  let best = 0
  let bestCost = Infinity
  for (let k = -45; k <= 45; k += 0.25) {
    let dev = 0
    for (const a of angles) dev += axisDev(a + k)
    // 主轴水平权重更高：宁可个别键留 30°，也不要把整张图拧成斜的（蒽、甾体就是这样）
    const cost = axisDev(pca + k) + 0.5 * (dev / angles.length)
    if (cost < bestCost - 1e-9) {
      bestCost = cost
      best = k
    }
  }
  return Math.round(best * 100) / 100
}

function cropMoleculeSvg(svg) {
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;left:-10000px;top:0;opacity:0;pointer-events:none'
  host.innerHTML = safeSvg(svg)
  document.body.appendChild(host)
  try {
    const el = host.querySelector('svg')
    if (!el) throw new Error('SVG 为空')
    const bg = el.querySelector(':scope > rect')
    if (bg) bg.remove()
    const bbox = el.getBBox()
    if (!bbox || !bbox.width || !bbox.height) throw new Error('结构图为空')
    const pad = 8
    const w = Math.ceil(bbox.width + pad * 2)
    const h = Math.ceil(bbox.height + pad * 2)
    el.setAttribute('viewBox', `${bbox.x - pad} ${bbox.y - pad} ${w} ${h}`)
    el.setAttribute('width', String(w))
    el.setAttribute('height', String(h))
    return { svg: el.outerHTML, w, h }
  } finally {
    host.remove()
  }
}

/*
 * 结构方向选择算法
 * -----------------
 * 目标：
 *   1. 横平竖直：键落在水平/垂直/±60° 的晶格方向上，不能整体歪几度；
 *   2. 尊重分子本来的长宽：竖长的分子就竖着画（横向空间宝贵，不为变宽去拧它）。
 *
 * 步骤：
 * 1. snapAngleDeg() 在 [-45°,45°] 里搜一个旋转量，把整张图吸到晶格上；
 * 2. 只有偏离 ≤20° 的小倾角才纠正（RDKit 常给几度随机倾斜，例如甲基橙 8.6°）；
 *    超过 20° 说明本来就是一个合法的晶格摆法（如 30°/90°/150° 的竖直稠环），保持原样；
 * 3. 只渲染这一个角度，按可用框等比缩放：scale = min(可用宽/w, 高度上限/h, 1.5)。
 *
 * 历史教训：v160 曾按“宽高比最大”挑方向，结果每个分子都被拧成横条；
 * 且用坐标预测会踩 RDKit 绘制坐标系差 30° 的坑。所以这里不再做方向比较。
 */
const UPSCALE_MAX = 1.5 // 显示时最多放大到原始绘制的 1.5 倍，避免三原子分子糊满整张卡
const SNAP_MAX_DEG = 20 // 只纠正小倾角；更大的偏移视为“这本来就是另一种正着的晶格摆法”

function normDeg(a) {
  return Math.round((((a % 360) + 360) % 360) * 10) / 10
}

async function moleculeSvg(source, { bond = 30, availW = 460, maxH = 420 } = {}) {
  const bucket = Math.round(availW / 80)
  const key = `b${bond}:${bucket}:${source}`
  if (molCache.has(key)) return molCache.get(key)

  const rdkit = await getRDKit()
  const mol = rdkit.get_mol(source)
  if (!mol) throw new Error('SMILES 无法解析：' + source.slice(0, 60))

  let best = null
  try {
    const molblock = mol.get_molblock()
    const pts = molPoints(molblock)
    const raw = snapAngleDeg(pts, molBonds(molblock, pts))
    const rotate = normDeg(Math.abs(raw) <= SNAP_MAX_DEG ? raw : 0)
    // 杂原子标签字号：RDKit 默认 ~0.6×键长，课本一般更大（符号更饱满、连到杂原子的键自然更短）。
    // 0.9 是拿课件截图（吡啶/胞嘧啶/尿嘧啶）对齐后选的：标签高度约占分子高度 16%，与课本一致。
    const opt = {
      width: 1400,
      height: 1400,
      rotate,
      fixedBondLength: bond,
      fixedFontSize: Math.round(bond * 0.85),
      // 再给标签留一点内边距：键会提前收住，不会画进字母里（课本也是键贴到符号边缘就停）
      additionalAtomLabelPadding: 0.08
    }
    const svg = mol.get_svg_with_highlights(JSON.stringify(opt))
    if (!svg || !svg.includes('<svg')) throw new Error('没有生成结构图')
    const cropped = cropMoleculeSvg(svg)
    const aspect = cropped.w / Math.max(1, cropped.h)
    const scale = Math.min(availW / cropped.w, maxH / cropped.h, UPSCALE_MAX)
    best = { ...cropped, rotate, aspect, scale }
  } finally {
    mol.delete()
  }
  molCache.set(key, best)
  if (molCache.size > MAX_MOL_CACHE) molCache.delete(molCache.keys().next().value)
  return best
}

// 显示尺寸：等比放大到填满可用宽度，但最多 1.5 倍；同时不许超过高度上限
function fitMolecule(svgEl, item, availW, maxH = 420) {
  if (!svgEl || !item) return
  const scale = Math.min(availW / item.w, maxH / item.h, UPSCALE_MAX)
  svgEl.style.width = Math.round(item.w * scale) + 'px'
  svgEl.style.height = 'auto'
  svgEl.style.maxWidth = '100%'
}

function reactionParts(info) {
  const source = info.source
  const m = source.match(/^([^>]*)>([^>]*)>([^>]*)$/)
  if (!m) throw new Error('反应式需要 反应物>>产物')
  const split = (s) => s.split('.').map((x) => x.trim()).filter(Boolean)
  const spectators = new Set(['[Cl-]', '[Br-]', '[I-]', '[Na+]', '[K+]', '[Li+]', 'Cl', 'Br', 'I', 'Na', 'K'])
  const clean = (arr) => {
    if (arr.length <= 1) return arr
    const keep = arr.filter((x) => !spectators.has(x))
    return keep.length ? keep : arr
  }
  const left = clean(split(m[1]))
  const right = clean(split(m[3]))
  const agents = split(m[2])
  if (!left.length || !right.length) throw new Error('反应物或产物为空')
  return { left, right, agents, conditions: info.conditions || '' }
}

function partsHtml(parts, svgs) {
  return parts
    .map((p, i) => {
      const s = svgs[i]
      const tip = s?.error ? `${p}：${s.error}` : p
      const body = s && s.svg ? s.svg : `<span class="chem-part-error" title="${esc(tip)}">SMILES 无法解析</span>`
      return `${i ? '<span class="chem-plus">+</span>' : ''}<span class="chem-part">${body}</span>`
    })
    .join('')
}

function makeFigure(kind, raw) {
  const info = parseBlock(kind, raw)
  const fig = document.createElement('figure')
  fig.className = 'chem-figure'
  fig.dataset.kind = kind
  fig.dataset.source = info.source
  fig.dataset.style = info.style || 'wedge'

  const canvas = document.createElement('div')
  canvas.className = 'chem-canvas'
  canvas.innerHTML = '<div class="chem-loading">结构加载中…</div>'
  fig.appendChild(canvas)

  const cap = document.createElement('figcaption')
  cap.className = 'chem-cap'
  if (info.label) {
    const l = document.createElement('span')
    l.className = 'chem-label'
    l.textContent = info.label
    cap.appendChild(l)
  }
  if (info.conditions && kind !== 'reaction') {
    const c = document.createElement('span')
    c.className = 'chem-cond'
    c.innerHTML = chemFormulaHtml(info.conditions)
    cap.appendChild(c)
  }
  if (info.source) {
  const copy = document.createElement('button')
  copy.type = 'button'
  copy.className = 'chem-copy'
  copy.textContent = '复制 SMILES'
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(info.source)
    } catch {}
    copy.textContent = '已复制'
    setTimeout(() => (copy.textContent = '复制 SMILES'), 1200)
  })
  cap.appendChild(copy)
  }
  fig.appendChild(cap)
  return { fig, info }
}

// 模型有时把「分子式」写成 reaction 块（左右同一个分子），或者只写一个分子。
// 这两种情况都不该画箭头，按单一结构显示。
function sameSet(a, b) {
  const norm = (arr) => arr.map((x) => x.replace(/\s+/g, '')).sort().join('.')
  return a.length > 0 && norm(a) === norm(b)
}

// “-”“—”“无”“none”这类占位条件不该渲染成一个孤零零的横杠
const PLACEHOLDER = /^(?:[-—–~·.。_]+|none|n\/a|null|无|空|不适用|无需)$/i
const cleanMeta = (s) => {
  const t = String(s || '').trim()
  return PLACEHOLDER.test(t) ? '' : t
}

/* ---------------- Fischer 投影（自绘 SVG） ----------------
 * RDKit 没有 Fischer 布局，而且它的 draw 会重新规整方向，所以这里不依赖它：
 * 投影是"约定画法"，按 rows（左 | 右）直接画，竖直链 + 横向键。
 * 竖键朝后、横键朝前（IUPAC 约定）；wedges: on 时把横向键画成小楔形更醒目。
 */
// Fischer 用「一个单位」做网格：竖键（相邻碳之间、首尾到端基）与横键都等于 unit，
// 这样横竖等长，看起来才是教科书那种方格网。
// 紧凑网格：横竖键都取 40（原 58 太长，与课件的短键 Fischer 投影不一致）。
const FISCHER_UNIT = 40
const FISCHER_PAD = 12
const FISCHER_CAP = 20

/* 左侧基团要写成"连接原子靠右"的形式：
 * NH2 → H2N、OH → HO、CH3 → H3C、CH2OH → HOCH2、COOH → HOOC、CHO → OHC …
 * 表里没有的，退化成"连接原子（首个元素）移到末尾"的简单规则；
 * 再不行就保留原样（至少键端和文字贴齐，不会出现悬空键）。
 */
const FISCHER_LEFT_FORM = new Map(
  Object.entries({
    H: 'H',
    OH: 'HO',
    O: 'O',
    NH2: 'H2N',
    NH: 'HN',
    NO2: 'O2N',
    SH: 'HS',
    S: 'S',
    CH3: 'H3C',
    CH2OH: 'HOCH2',
    CH2CH3: 'H3CH2C',
    CHO: 'OHC',
    COOH: 'HOOC',
    COOCH3: 'H3COOC',
    CONH2: 'H2NOC',
    CN: 'NC',
    OCH3: 'H3CO',
    OC2H5: 'H5C2O',
    SO3H: 'HO3S',
    SO3Na: 'NaO3S',
    PO3H2: 'H2O3P',
    F: 'F',
    Cl: 'Cl',
    Br: 'Br',
    I: 'I'
  }).map(([k, v]) => [k.toUpperCase(), v])
)

function fischerLeftLabel(textRaw) {
  const text = String(textRaw || '').trim()
  if (!text) return ''
  const hit = FISCHER_LEFT_FORM.get(text.toUpperCase())
  if (hit) return hit
  // 兜底：CH3 / NH2 这类「元素 + 氢数」的简单写法
  const m = text.match(/^([A-Z][a-z]?)(\d*)H(\d*)$/)
  if (m && !m[2] && m[3]) return `H${m[3]}${m[1]}`
  const m2 = text.match(/^([A-Z][a-z]?)$/)
  if (m2) return text
  return text
}

// 这些是"连接原子写在末尾"的形式（HO、H2N、HOOC…），端基对齐方向要反过来
const FISCHER_REVERSED = new Set(
  ['HO', 'H2N', 'HN', 'H2NOC', 'H3C', 'HOCH2', 'H3CH2C', 'OHC', 'HOOC', 'H3COOC', 'H3CO', 'H5C2O', 'HO3S', 'NaO3S', 'H2O3P', 'O2N', 'HS', 'NC'].map((x) => x.toUpperCase())
)

/* 基团文字的下标/上标：模型和用户都只能打 "NH2"、"CH3"、"SO4^2-"，这里自动排版成
 * NH₂ / CH₃ / SO₄²⁻。规则：
 *  - 字母、括号、方括号、点：普通字号
 *  - 数字：下标（水合物 "·5H2O" 里的系数保持普通字号）
 *  - + / - / −：上标；"[Fe(CN)6]3-" 这种括号后的数字也按上标（电荷）
 */
const FISCHER_SUB = 9.5
const FISCHER_SUB_DY = 3.2
const FISCHER_SUP_DY = 4.2

function chemFormulaMarkup(raw) {
  const text = String(raw || '')
  if (!text) return ''
  let out = ''
  let pending = 0 // 基线偏移量，下一次普通文字要抵消掉
  const emit = (str) => {
    if (!str) return
    if (pending) {
      out += `<tspan dy="${-pending}">${esc(str)}</tspan>`
      pending = 0
    } else out += esc(str)
  }
  let i = 0
  let afterDot = false
  let forceSuper = false
  while (i < text.length) {
    const ch = text[i]
    if (/\d/.test(ch)) {
      let num = ''
      while (i < text.length && /\d/.test(text[i])) num += text[i++]
      const isCharge = forceSuper || (/[+\-−]/.test(text[i] || '') && text.slice(0, i).trim().endsWith(']'))
      forceSuper = false
      if (afterDot) {
        emit(num)
        afterDot = false
      } else if (isCharge) {
        out += `<tspan dy="${-FISCHER_SUP_DY}" font-size="${FISCHER_SUB}">${esc(num)}</tspan>`
        pending = -FISCHER_SUP_DY
      } else {
        out += `<tspan dy="${FISCHER_SUB_DY}" font-size="${FISCHER_SUB}">${esc(num)}</tspan>`
        pending = FISCHER_SUB_DY
      }
      continue
    }
    if (ch === '+' || ch === '-' || ch === '−') {
      out += `<tspan dy="${-FISCHER_SUP_DY}" font-size="${FISCHER_SUB}">${esc(ch)}</tspan>`
      pending = -FISCHER_SUP_DY
      i++
      continue
    }
    if (ch === '^') {
      forceSuper = true
      i++
      continue
    }
    if (ch === '·') {
      emit('·')
      afterDot = true
      i++
      continue
    }
    let word = ''
    while (i < text.length && /[A-Za-z()\[\]*]/.test(text[i])) word += text[i++]
    if (word) emit(word)
    else {
      emit(ch)
      i++
    }
  }
  return out
}

/* HTML 版化学式排版（反应箭头上的试剂/条件用）：NH2 → NH<sub>2</sub>、SO4^2- → SO<sub>4</sub><sup>2-</sup> */
function chemFormulaHtml(raw) {
  const text = String(raw || '')
  if (!text) return ''
  let out = ''
  let i = 0
  let afterDot = false
  let forceSuper = false
  const emit = (str) => {
    if (str) out += esc(str)
  }
  while (i < text.length) {
    const ch = text[i]
    if (/\d/.test(ch)) {
      let num = ''
      while (i < text.length && /\d/.test(text[i])) num += text[i++]
      const isCharge = forceSuper || (/[+\-−]/.test(text[i] || '') && text.slice(0, i).trim().endsWith(']'))
      forceSuper = false
      if (afterDot) {
        emit(num)
        afterDot = false
      } else if (isCharge) out += `<sup>${esc(num)}</sup>`
      else out += `<sub>${esc(num)}</sub>`
      continue
    }
    if (ch === '+' || ch === '-' || ch === '−') {
      out += `<sup>${esc(ch)}</sup>`
      i++
      continue
    }
    if (ch === '^') {
      forceSuper = true
      i++
      continue
    }
    if (ch === '·') {
      emit('·')
      afterDot = true
      i++
      continue
    }
    let word = ''
    while (i < text.length && /[A-Za-z()\[\]*]/.test(text[i])) word += text[i++]
    if (word) emit(word)
    else {
      emit(ch)
      i++
    }
  }
  return out
}

function fischerSvg(info) {
  const f = info.fischer || {}
  const rows = (Array.isArray(f.rows) ? f.rows : []).filter((r) => r && (r.left || r.right))
  if (!rows.length) throw new Error('Fischer 需要 rows（每行「左 | 右」）')
  const top = String(f.top || '').trim()
  const bottom = String(f.bottom || '').trim()
  const n = rows.length
  const unit = FISCHER_UNIT
  const y0 = FISCHER_PAD + (top ? FISCHER_CAP : 0) + unit // 第一个碳
  const yLast = y0 + (n - 1) * unit
  const chainTop = y0 - unit
  const chainBottom = yLast + unit
  const labelChars = Math.max(
    ...rows.map((r) => Math.max(String(r.left || '').length, String(r.right || '').length)),
    top.length,
    bottom.length
  )
  const labelW = Math.min(120, labelChars * 9 + 16)
  const half = unit
  const width = Math.ceil(half * 2 + labelW * 2 + 16)
  const height = Math.ceil(chainBottom + (bottom ? FISCHER_CAP + 8 : 0) + FISCHER_PAD)
  const cx = Math.round(width / 2)
  const parts = []
  const line = (x1, y1, x2, y2, cls = 'chem-fischer-bond') =>
    `<line class="${cls}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" />`
  const wedge = (x1, y, dir) =>
    `<polygon class="chem-fischer-wedge" points="${x1},${y - 2.6} ${x1},${y + 2.6} ${x1 + dir * half},${y + 5.4} ${x1 + dir * half},${y - 5.4}" />`

  // 主链竖线：从端基处一直到另一端，长度正好是整数个 unit
  parts.push(line(cx, chainTop, cx, chainBottom))
  // 端基也要让"连接原子"对准竖线：正常写法（CH2OH/COOH/CHO，连接原子在首）左对齐到线，
  // 反过来写的（HO/H2N/HOOC，连接原子在尾）右对齐到线。
  const capAlign = (label) => (FISCHER_REVERSED.has(String(label).toUpperCase()) ? 'end' : 'start')
  const capX = (label) => (capAlign(label) === 'end' ? cx + 5 : cx - 5)
  if (top) parts.push(`<text class="chem-fischer-cap" x="${capX(top)}" y="${chainTop - 5}" text-anchor="${capAlign(top)}">${chemFormulaMarkup(top)}</text>`)
  if (bottom) parts.push(`<text class="chem-fischer-cap" x="${capX(bottom)}" y="${chainBottom + 15}" text-anchor="${capAlign(bottom)}">${chemFormulaMarkup(bottom)}</text>`)

  rows.forEach((row, i) => {
    const y = y0 + i * unit
    if (f.wedges) {
      parts.push(wedge(cx, y, -1))
      parts.push(wedge(cx, y, 1))
    } else {
      parts.push(line(cx - half, y, cx, y))
      parts.push(line(cx, y, cx + half, y))
    }
    // 键必须顶到"成键的那个原子"上：左侧基团写成反序（NH2 → H2N），
    // 让连接原子紧贴键端；文字锚点只留 2px 视觉间隙，不再空出 8px。
    if (row.left) {
      parts.push(`<text class="chem-fischer-text" x="${cx - half}" y="${y + 5}" text-anchor="end">${chemFormulaMarkup(fischerLeftLabel(row.left))}</text>`)
    }
    if (row.right) {
      parts.push(`<text class="chem-fischer-text" x="${cx + half}" y="${y + 5}" text-anchor="start">${chemFormulaMarkup(row.right)}</text>`)
    }
  })

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" class="chem-fischer" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${esc(info.label || 'Fischer 投影')}">
    <style>
      .chem-fischer{color:#263140}
      .chem-fischer-bond{stroke:currentColor;stroke-width:1.6;stroke-linecap:round}
      .chem-fischer-wedge{fill:currentColor;opacity:.9}
      .chem-fischer-text{fill:currentColor;font-size:13px;font-family:inherit}
      .chem-fischer-cap{fill:currentColor;font-size:13px;font-weight:600;font-family:inherit}
    </style>
    ${parts.join('\n    ')}
  </svg>`
  return { svg, w: width, h: height }
}

async function drawFischer(fig, info) {
  const { svg, w } = fischerSvg(info)
  const canvas = fig.querySelector('.chem-canvas')
  canvas.innerHTML = svg
  const el = canvas.querySelector('svg')
  el.style.width = Math.min(w, 420) + 'px'
  el.style.height = 'auto'
  el.style.maxWidth = '100%'
  fig.dataset.state = 'done'
  fig.dataset.style = 'fischer'
}

async function drawSingle(fig, info, source) {
  const canvas = fig.querySelector('.chem-canvas')
  // 用卡片实际可用宽度决定朝向和显示尺寸（换窗口/窄屏都会重新算）
  const availW = Math.min(460, Math.max(200, Math.round((canvas?.clientWidth || 460) - 24)))
  const item = await moleculeSvg(source, { bond: 30, availW, maxH: 420 })
  canvas.innerHTML = item.svg
  fig.dataset.rotate = String(item.rotate)
  const svgEl = canvas.querySelector('svg')
  fitMolecule(svgEl, item, availW, 420)
  if (svgEl) {
    svgEl.setAttribute('role', 'img')
    svgEl.setAttribute('aria-label', info.label || source)
  }
  fig.dataset.state = 'done'
}

async function drawReaction(fig, info, r) {
  r ??= reactionParts(info)
  const safe = async (s) => {
    try {
      return await moleculeSvg(s, { bond: 18 })
    } catch (e) {
      return { error: String(e.message || e), source: s }
    }
  }
  const [leftSvgs, rightSvgs] = await Promise.all([
    Promise.all(r.left.map(safe)),
    Promise.all(r.right.map(safe))
  ])
  const all = [...leftSvgs, ...rightSvgs]
  const canvas = fig.querySelector('.chem-canvas')

  // 引擎没起来（CSP 拦了 eval、wasm 缺失、初始化超时）时，别再逐个显示“SMILES 无法解析”误导人
  const initError = all.length && all.every((x) => x.error && /RDKit|Content Security|Refused|wasm|初始化/i.test(x.error))
  if (initError) {
    fig.dataset.state = 'error'
    canvas.textContent = ''
    const err = document.createElement('div')
    err.className = 'chem-error'
    err.textContent = '化学引擎未能加载：' + String(all[0].error).slice(0, 160)
    const pre = document.createElement('pre')
    pre.textContent = info.source
    canvas.append(err, pre)
    return
  }

  const above = cleanMeta(info.reagents || (r.agents.length ? r.agents.join(' · ') : ''))
  const below = cleanMeta(info.conditions)
  canvas.innerHTML = `<div class="chem-rxn">
    <div class="chem-side">${partsHtml(r.left, leftSvgs)}</div>
    <div class="chem-rxn-arrow${above || below ? ' has-labels' : ''}">
      ${above ? `<span class="chem-agents">${chemFormulaHtml(above)}</span>` : ''}
      <span class="chem-arrow-line"></span>
      ${below ? `<span class="chem-cond-arrow">${chemFormulaHtml(below)}</span>` : ''}
    </div>
    <div class="chem-side">${partsHtml(r.right, rightSvgs)}</div>
  </div>`
  fig.dataset.state = all.some((x) => x.error) ? 'partial' : 'done'
}

async function draw(fig, kind, info) {
  const canvas = fig.querySelector('.chem-canvas')
  try {
    // 兜底：smiles 块里出现 ">" 说明是反应式
    if (kind === 'smiles' && String(info.source || '').includes('>')) return draw(fig, 'reaction', info)
    if (kind === 'fischer' || info.style === 'fischer') {
      try {
        return await drawFischer(fig, info)
      } catch (e) {
        // 投影数据不全时回退楔形（有 SMILES 才可能）
        if (!info.source) throw e
        fig.dataset.style = 'wedge'
        const note = document.createElement('div')
        note.className = 'chem-error'
        note.textContent = '投影数据不完整，已改用楔形式显示'
        await drawSingle(fig, info, info.source)
        fig.querySelector('.chem-canvas')?.appendChild(note)
        return
      }
    }
    if (kind === 'reaction') {
      const src = String(info.source || '')
      // 没有 > 的「反应式」其实只是一个分子（模型标错了块类型）
      if (!src.includes('>')) {
        fig.dataset.kind = 'smiles'
        return await drawSingle(fig, info, src)
      }
      const r = reactionParts(info)
      if (sameSet(r.left, r.right)) {
        // 左右完全一样：模型把「分子式」写成了 reaction，画一个结构就够了，别画箭头
        fig.dataset.kind = 'smiles'
        return await drawSingle(fig, info, r.left.join('.'))
      }
      return await drawReaction(fig, info, r)
    }
    return await drawSingle(fig, info, info.source)
  } catch (e) {
    fig.dataset.state = 'error'
    canvas.textContent = ''
    const err = document.createElement('div')
    err.className = 'chem-error'
    err.textContent = '结构解析失败：' + String(e.message || e)
    const pre = document.createElement('pre')
    pre.textContent = info.source
    canvas.append(err, pre)
  }
}

// 模型经常把化学块写成不带语言标记的围栏（``` 直接写 label:/reaction:），
// 甚至标成 text；这里按内容嗅探，避免整块退化成普通代码卡片。
function sniffChemKind(raw) {
  const s = String(raw || '').trim()
  if (!s || s.length > 2000) return ''
  const hasField = /^(label|reaction|smiles|fischer|conditions|reagents|top|bottom|rows|wedges|style)\s*:/im.test(s)
  if (!hasField) {
    // 单行裸 SMILES（模型有时写成 ```text 或空语言）：先看形态，后面还要 RDKit 校验才会替换
    const one = s.split(/\n/).map((l) => l.trim()).filter(Boolean)
    if (one.length !== 1) return ''
    const x = one[0]
    if (x.length < 2 || /\s/.test(x)) return ''
    if (!/^[A-Za-z0-9@+\-\[\]()=#$:\/\\%.]+$/.test(x)) return ''
    if (/^[A-Za-z]+$/.test(x) && x.length < 3) return '' // 防止把 "C"/"O"/"Cl" 这种单字母/短词当成分子
    if (looksLikeSmiles(x)) return 'smiles'
    return ''
  }
  if (/^reaction\s*:/im.test(s) && s.includes('>>')) return 'reaction'
  if (/^fischer\s*:/im.test(s)) return 'fischer'
  if (/^smiles\s*:/im.test(s)) return 'smiles'
  if (/^rows\s*:/im.test(s)) return 'fischer'
  return ''
}

// 对"猜出来的"裸 SMILES 做一次 RDKit 试解析：解析不了就保留原代码块，避免把普通文本变成报错图
async function canParseSmiles(raw) {
  try {
    const probe = parseBlock('smiles', raw)
    const src = normalizeSmiles(probe.source || '')
    if (!src) return false
    const rdkit = await getRDKit()
    const mol = rdkit.get_mol(src)
    if (!mol) return false
    try { mol.delete() } catch {}
    return true
  } catch {
    return false
  }
}

export async function enhanceChemBlocks(root) {
  if (!root || root.classList?.contains('streaming')) return
  const pres = [...root.querySelectorAll('pre')].filter((p) => p.querySelector('code'))
  for (const pre of pres) {
    const code = pre.querySelector('code')
    let lang = (code.className.match(/(?:language|lang)-([\w+#.-]+)/) || [])[1] || ''
    const raw = code.textContent || ''
    if (!raw.trim()) continue
    if (lang !== 'smiles' && lang !== 'reaction' && lang !== 'fischer') {
      if (!['', 'text', 'plaintext', 'txt'].includes(lang)) continue
      const sniffed = sniffChemKind(raw)
      if (!sniffed) continue
      // 没写字段的裸 SMILES 是猜的，必须 RDKit 能解析才替换；否则保留代码块
      if (!/^(label|reaction|smiles|fischer|conditions|reagents|top|bottom|rows|wedges|style)\s*:/im.test(raw) && !(await canParseSmiles(raw))) continue
      lang = sniffed
    }
    // 只有 label:/conditions:、没有 SMILES 的空块：保留原代码块，
    // 不要交给 RDKit（否则会渲染出一个空分子，报“结构图为空”——v147 用户报过）
    const probe = parseBlock(lang, raw)
    if (lang !== 'fischer' && (!probe.source || !probe.source.trim())) continue
    // 反应被写进了 smiles 块：有 ">>" 就按反应画
    const kind = lang === 'smiles' && probe.source.includes('>') ? 'reaction' : lang
    const { fig, info } = makeFigure(kind, raw)
    fig.dataset.state = 'rendering'
    pre.replaceWith(fig)
    const guard = setTimeout(() => {
      // 只有「还在渲染」才算超时；partial（部分组分画不出来）和 done/error 都是终态，
      // 以前 partial 被当成没完成，15 秒后把已经画好的图覆盖成“渲染超时”
      if (fig.dataset.state !== 'rendering') return
      fig.dataset.state = 'error'
      const c = fig.querySelector('.chem-canvas')
      if (!c) return
      c.textContent = ''
      const e = document.createElement('div')
      e.className = 'chem-error'
      e.textContent = '结构渲染超时，请刷新后重试'
      const p = document.createElement('pre')
      p.textContent = info.source
      c.append(e, p)
    }, 15000)
    draw(fig, lang, info)
      .catch(() => {
        if (fig.dataset.state === 'rendering') fig.dataset.state = 'error'
      })
      .finally(() => clearTimeout(guard))
  }
}
