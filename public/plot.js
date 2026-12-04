// 回答里的 ```plot 块：JSON 描述 → JSXGraph 函数图
// 语法见 docs/v195-plot-plan.md；表达式不 eval，只接受白名单函数，交给 JSXGraph 编译。

const LIB_URL = './vendor/jsxgraph/jxg.js'
const CSS_URL = './vendor/jsxgraph/jxg.css'
const MAX_CURVES = 6
const MAX_EXPR = 300
const ALLOWED = new Set([
  'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'sinh', 'cosh', 'tanh',
  'exp', 'log', 'ln', 'sqrt', 'abs', 'pow', 'floor', 'ceil', 'round', 'min', 'max', 'sign',
  'PI', 'E'
])
const COLORS = ['#6d8dff', '#f59e0b', '#10b981', '#ef4444', '#8b5cf6', '#0ea5e9']

export class PlotSpecError extends Error {}

let libPromise = null
const boards = new Set()

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
}

function checkExpr(src, vars) {
  const s = String(src ?? '').trim()
  if (!s) throw new PlotSpecError('表达式为空')
  if (s.length > MAX_EXPR) throw new PlotSpecError('表达式过长（上限 300 字符）')
  if (/[`'"\[\]{};\\]/.test(s)) throw new PlotSpecError('表达式里不能有引号、方括号或分号')
  if (!/^[0-9A-Za-z+\-*/^().,\s=]+$/.test(s)) throw new PlotSpecError('表达式包含不允许的字符')
  const names = s.match(/[A-Za-z_][A-Za-z0-9_]*/g) || []
  for (const n of names) {
    if (vars.includes(n) || ALLOWED.has(n)) continue
    throw new PlotSpecError(`不支持的函数或变量「${n}」（可用：sin/cos/tan/exp/log/sqrt/abs/pow…）`)
  }
  // JS 的 log 是自然对数，模型常写 ln：统一成 log
  return s.replace(/\bln\s*\(/g, 'log(')
}

function range(v, name) {
  if (!Array.isArray(v) || v.length !== 2) throw new PlotSpecError(`${name} 必须是 [min, max]`)
  const a = Number(v[0])
  const b = Number(v[1])
  if (!Number.isFinite(a) || !Number.isFinite(b) || a === b) throw new PlotSpecError(`${name} 的范围无效`)
  return a < b ? [a, b] : [b, a]
}

export function parsePlotSpec(text) {
  let spec
  try {
    spec = JSON.parse(String(text || ''))
  } catch (e) {
    throw new PlotSpecError('JSON 解析失败：' + String(e.message || e).slice(0, 80))
  }
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new PlotSpecError('内容必须是一个 JSON 对象')

  const [x0, x1] = range(spec.x ?? [-10, 10], 'x')
  const [y0, y1] = range(spec.y ?? [-6, 6], 'y')
  let curves = spec.curves
  if (!curves && typeof spec.fn === 'string') curves = [{ fn: spec.fn }]
  if (!Array.isArray(curves) || !curves.length) throw new PlotSpecError('缺少 curves（或简写 fn）')
  if (curves.length > MAX_CURVES) throw new PlotSpecError(`一张图最多 ${MAX_CURVES} 条曲线`)

  const out = []
  for (const [i, c] of curves.entries()) {
    if (!c || typeof c !== 'object') throw new PlotSpecError(`第 ${i + 1} 条曲线格式不对`)
    const type = c.type || (c.eq ? 'implicit' : 'fn')
    const color = /^#[0-9a-f]{6}$/i.test(c.color || '') ? c.color : COLORS[i % COLORS.length]
    if (type === 'fn') {
      out.push({ type, expr: checkExpr(c.fn || c.expr, ['x']), label: String(c.label || '').slice(0, 60), color })
    } else if (type === 'implicit') {
      const eq = String(c.eq || c.fn || c.expr || '')
      const parts = eq.split('=')
      if (parts.length > 2) throw new PlotSpecError('隐函数只能有一个等号')
      const expr = parts.length === 2
        ? `(${checkExpr(parts[0], ['x', 'y'])}) - (${checkExpr(parts[1], ['x', 'y'])})`
        : checkExpr(eq, ['x', 'y'])
      out.push({ type, expr, label: String(c.label || '').slice(0, 60), color })
    } else if (type === 'points') {
      const pts = Array.isArray(c.points) ? c.points : []
      if (!pts.length || pts.length > 60) throw new PlotSpecError('points 需要 1–60 个点')
      out.push({
        type,
        points: pts.map((p) => {
          const px = Number(p?.[0])
          const py = Number(p?.[1])
          if (!Number.isFinite(px) || !Number.isFinite(py)) throw new PlotSpecError('点的坐标必须是数字')
          return [px, py, String(p?.[2] || '').slice(0, 20)]
        }),
        color
      })
    } else {
      throw new PlotSpecError(`不支持的曲线类型「${type}」（第一版支持 fn / implicit / points）`)
    }
  }

  return {
    x: [x0, x1],
    y: [y0, y1],
    height: Math.min(720, Math.max(160, Number(spec.height) || 320)),
    grid: spec.grid !== false,
    title: String(spec.title || '').slice(0, 80),
    xlabel: String(spec.xlabel || '').slice(0, 40),
    ylabel: String(spec.ylabel || '').slice(0, 40),
    curves: out
  }
}

export function loadJXG() {
  if (window.JXG) return Promise.resolve(window.JXG)
  if (libPromise) return libPromise
  libPromise = new Promise((resolve, reject) => {
    const css = document.createElement('link')
    css.rel = 'stylesheet'
    css.href = CSS_URL
    document.head.appendChild(css)
    const s = document.createElement('script')
    s.src = LIB_URL
    s.onload = () => (window.JXG ? resolve(window.JXG) : reject(new PlotSpecError('图表库加载失败')))
    s.onerror = () => reject(new PlotSpecError('图表库加载失败（vendor/jsxgraph/jxg.js 缺失）'))
    document.head.appendChild(s)
  })
  return libPromise
}

function makeFigure(spec, raw) {
  const fig = document.createElement('figure')
  fig.className = 'plot-figure'
  const canvas = document.createElement('div')
  canvas.className = 'plot-canvas'
  canvas.style.height = spec.height + 'px'
  canvas.innerHTML = '<div class="plot-loading">图表加载中…</div>'
  fig.appendChild(canvas)
  const cap = document.createElement('figcaption')
  cap.className = 'plot-cap'
  const legends = spec.curves
    .filter((c) => c.label)
    .map((c) => `<span class="plot-legend"><i style="background:${esc(c.color)}"></i>${esc(c.label)}</span>`)
    .join('')
  cap.innerHTML = `<span class="plot-legends">${legends}</span>
    <span class="plot-tools">
      <button type="button" data-act="reset">重置视图</button>
      <button type="button" data-act="copy">复制代码</button>
      <button type="button" data-act="svg">下载 SVG</button>
    </span>`
  fig.appendChild(cap)
  fig.dataset.source = raw
  return { fig, canvas }
}

function initBoard(JXG, canvas, spec) {
  const board = JXG.JSXGraph.initBoard(canvas, {
    boundingbox: [spec.x[0], spec.y[1], spec.x[1], spec.y[0]],
    axis: true,
    grid: spec.grid,
    showCopyright: false,
    showNavigation: false,
    // 左键按住拖动即可平移；滚轮缩放由下面的 zoomAtCenter 接管（以画布中心为锚点）
    pan: { enabled: true, needShift: false, needTwoFingers: false },
    zoom: { enabled: false, wheel: false },
    defaultAxes: { strokeColor: '#94a3b8', highlight: false, strokeWidth: 1 },
    defaultGrid: { strokeColor: '#e2e8f0', highlight: false },
    default: { color: '#334155', highlightStrokeColor: '#6d8dff' }
  })
  for (const c of spec.curves) {
    if (c.type === 'fn') {
      board.create('functiongraph', [c.expr], { strokeColor: c.color, strokeWidth: 2, highlight: false })
    } else if (c.type === 'implicit') {
      board.create('implicitcurve', [c.expr], { strokeColor: c.color, strokeWidth: 2, highlight: false })
    } else if (c.type === 'points') {
      for (const [px, py, name] of c.points) {
        board.create('point', [px, py], {
          name, size: 3, fixed: true, withLabel: Boolean(name),
          strokeColor: c.color, fillColor: c.color, highlight: false
        })
      }
    }
  }
  if (spec.xlabel) board.create('text', [(spec.x[0] + spec.x[1]) / 2, spec.y[0] - (spec.y[1] - spec.y[0]) * 0.07, spec.xlabel], { anchorX: 'middle', fontSize: 12, strokeColor: '#64748b' })
  if (spec.ylabel) board.create('text', [spec.x[0] + (spec.x[1] - spec.x[0]) * 0.03, (spec.y[0] + spec.y[1]) / 2, spec.ylabel], { anchorX: 'left', fontSize: 12, strokeColor: '#64748b' })
  if (spec.title) {
    const t = document.createElement('div')
    t.className = 'plot-title'
    t.textContent = spec.title
    canvas.parentElement.insertBefore(t, canvas)
  }
  return board
}

function zoomAtCenter(board, factor) {
  const [x1, y1, x2, y2] = board.getBoundingBox()
  const cx = (x1 + x2) / 2
  const cy = (y1 + y2) / 2
  const w = Math.abs(x2 - x1) * factor
  const h = Math.abs(y1 - y2) * factor
  // 防止缩到 0 或者放大到天文数字
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 1e-4 || h < 1e-4 || w > 1e7 || h > 1e7) return
  board.setBoundingBox([cx - w / 2, cy + h / 2, cx + w / 2, cy - h / 2], false)
}

function svgOf(board) {
  return board.containerObj?.querySelector('svg') || null
}

function wireTools(fig, board, spec, raw) {
  fig.addEventListener('click', async (e) => {
    const act = e.target?.dataset?.act
    if (!act) return
    if (act === 'reset') {
      board.setBoundingBox([spec.x[0], spec.y[1], spec.x[1], spec.y[0]], false)
    } else if (act === 'copy') {
      try {
        await navigator.clipboard.writeText(raw)
        e.target.textContent = '已复制'
      } catch {
        e.target.textContent = '复制失败'
      }
      setTimeout(() => (e.target.textContent = '复制代码'), 1200)
    } else if (act === 'svg') {
      const svg = svgOf(board)
      if (!svg) return
      const clone = svg.cloneNode(true)
      clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
      const blob = new Blob([new XMLSerializer().serializeToString(clone)], { type: 'image/svg+xml' })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = 'plot.svg'
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 2000)
    }
  })
}

export function destroyPlot(fig) {
  const board = fig?.__board
  if (!board) return
  boards.delete(board)
  try {
    window.JXG?.JSXGraph?.freeBoard(board)
  } catch {}
  fig.__board = null
}

function disposeStale() {
  for (const board of boards) {
    if (!board.containerObj?.isConnected) {
      boards.delete(board)
      try {
        window.JXG?.JSXGraph?.freeBoard(board)
      } catch {}
    }
  }
}

async function renderOne(fig, canvas, spec, raw) {
  try {
    const JXG = await loadJXG()
    canvas.textContent = ''
    // 必须等容器有尺寸，否则 JSXGraph 会按 0 宽高初始化
    const w = canvas.clientWidth || 600
    canvas.style.width = w + 'px'
    const board = initBoard(JXG, canvas, spec)
    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault()
        // deltaY > 0 缩小，< 0 放大；用指数保证连续缩放的步长稳定
        const factor = Math.min(2, Math.max(0.5, Math.exp(e.deltaY * 0.0015)))
        zoomAtCenter(board, factor)
      },
      { passive: false }
    )
    boards.add(board)
    fig.__board = board
    wireTools(fig, board, spec, raw)
    const ro = new ResizeObserver(() => {
      if (!board.containerObj?.isConnected) return ro.disconnect()
      board.resizeContainer(Math.max(160, canvas.clientWidth), Math.max(160, canvas.clientHeight), true, true)
    })
    ro.observe(canvas)
    fig.dataset.state = 'done'
  } catch (e) {
    fig.dataset.state = 'error'
    canvas.textContent = ''
    const err = document.createElement('div')
    err.className = 'plot-error'
    err.textContent = '图表渲染失败：' + String(e?.message || e)
    const pre = document.createElement('pre')
    pre.textContent = raw
    canvas.append(err, pre)
  }
}

export function enhancePlotBlocks(root) {
  if (!root || root.classList?.contains('streaming')) return
  disposeStale()
  const pres = [...root.querySelectorAll('pre')].filter((p) => p.querySelector('code'))
  for (const pre of pres) {
    const code = pre.querySelector('code')
    const lang = (code.className.match(/(?:language|lang)-([\w+#.-]+)/) || [])[1] || ''
    if (lang !== 'plot') continue
    const raw = code.textContent || ''
    let spec
    try {
      spec = parsePlotSpec(raw)
    } catch (e) {
      const fig = document.createElement('figure')
      fig.className = 'plot-figure'
      const err = document.createElement('div')
      err.className = 'plot-error'
      err.textContent = '图表配置有误：' + String(e?.message || e)
      const src = document.createElement('pre')
      src.textContent = raw
      fig.append(err, src)
      pre.replaceWith(fig)
      continue
    }
    const { fig, canvas } = makeFigure(spec, raw)
    pre.replaceWith(fig)
    renderOne(fig, canvas, spec, raw)
  }
}
