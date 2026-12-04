# 方案：回答里画函数图（```plot 块）

> 状态：**只出方案，未实现**。目标版本 1.4.0（功能更新 → minor），UI v195。

## 1. 目标与非目标

**目标**：模型在回答里写 ```plot 代码块，前端渲染成可缩放/拖动的函数图，和现在的 `smiles` /
`reaction` / `fischer` 一样内联在卡片里；离线可用、浅色主题、移动端可用。

**非目标**（第一版不做）：3D 曲面、动画、复杂几何作图、服务端渲染、导出 PNG（先给 SVG）。

## 2. 块语法（JSON，严格校验）

```plot
{
  "x": [-6, 6],
  "y": [-2, 4],
  "curves": [
    { "fn": "sin(x)", "label": "y = sin x" },
    { "fn": "x^2 / 4" }
  ]
}
```

可选项：

| 字段 | 说明 |
|---|---|
| `title` / `xlabel` / `ylabel` | 图标题与坐标轴名 |
| `grid` | 是否画网格，默认 true |
| `height` | 高度 px，默认 320，限制 160–720 |
| `curves[].type` | `fn`（默认）/ `param`（参数方程）/ `implicit`（隐函数）/ `points` |
| `curves[].color` | 覆盖默认色板 |
| `sliders` | 第二版：`[{name,min,max,init,step}]`，拖动实时重算 |

为什么用 JSON 而不是自由表达式块：模型输出不可控，JSON 能一次解析、逐字段校验、拒绝多余字段；
自由文本还得自己写解析器。

## 3. 代码结构

新增 `public/plot.js`（约 250 行，ES module）：

```
parsePlotSpec(text)  →  object | throw PlotSpecError（带中文原因）
validateSpec(spec)   →  归一化：上限 6 条曲线、定义域裁剪、字符串长度 ≤ 200
loadJXG()            →  Promise<JXG>，只注入一次 vendor/jsxgraph/jxg.js + jxg.css
enhancePlotBlocks(root)  →  与 enhanceChemBlocks 同契约：找 pre>code.language-plot，
                          校验 → 建 <figure class="plot-figure"> → 懒加载 → 渲染 → 替换
destroyPlot(fig) / disposeAll()  →  重渲染/切换节点时释放 board
```

改动点：

| 文件 | 改动 |
|---|---|
| `public/plot.js` | 新增，全部逻辑 |
| `public/vendor/jsxgraph/{jxg.js,jxg.css,LICENSE}` | vendoring（996 KB + 4.8 KB，MIT） |
| `public/app.js` | `enhanceChemBlocks(sheet)` 之后加 `enhancePlotBlocks(sheet)`（约 1 行 + import） |
| `public/style.css` | `.plot-figure` / `.plot-canvas` / `.plot-error` / 工具栏样式 |
| `lib/context.mjs` | 系统提示词加 ```plot 使用规则 |
| `scripts/test-ui.mjs` | 新增断言 |
| `scripts/bump-version.mjs` | 可选：vendor 引用带 `?v=` cache-bust |

`chem.js` **不动**：它的 enhance 循环只认 smiles/reaction/fischer，plot 块会被自然跳过。

## 4. 懒加载与离线

- 首次出现 plot 块才 `<script src="vendor/jsxgraph/jxg.js">`；并发多个块共享同一个 Promise；
- 离线/`file://` 直接可用（无 CDN、无网络请求）；
- 脚本加载失败 → 保留原代码块 + 一行「图表库加载失败，已显示源码」，不影响其他回答。

## 5. 视觉与主题

- 只接浅色（1.3.0 起无深色）：board 透明底、坐标轴 `#94a3b8`、网格 `#e2e8f0`、
  文字 `#334155`、曲线默认色板 `#6d8dff / #f59e0b / #10b981 / #ef4444 / #8b5cf6`；
- 字号 12px，和正文一致；`height` 默认 320，宽度 100%；
- 容器尺寸变化用 `ResizeObserver`（防抖 150ms）调 `board.resizeContainer`；
- 图注复用 chem 的 `figcaption` 样式：`label` + 右侧按钮「重置视图 / 复制代码 / 下载 SVG」。

## 6. 交互

- 拖动平移、滚轮/双指缩放（JSXGraph 内置）；
- 「重置视图」回到 `x/y` 初始窗口；
- 悬停坐标提示、滑块、参数动画放第二版；
- 移动端重点测：PWA、Android WebView（长按选择冲突）。

## 7. 安全

- **不 eval 模型文本**：函数交给 JSXGraph 的 JessieCode 编译，作用域只暴露
  `sin cos tan asin acos atan exp log sqrt abs pow floor ceil round min max PI E`；
- JSON 解析 + 字段白名单，超长/多余字段直接拒绝并显示原因；
- 标签文本走 `textContent`，不拼 HTML。

## 8. 模型提示词

在回答规则里加一段：

> 需要展示函数图像时，用 ```plot 代码块，内容是 JSON（见下例）。表达式只使用
> `sin/cos/tan/exp/log/sqrt/abs/pow/PI/E` 这些函数和 `+ - * / ^`，不要写 JavaScript。
> 一张图最多 4 条曲线；不确定定义域时给 `x:[-10,10]`。

## 9. 测试计划

UI（`scripts/test-ui.mjs`）：

1. 回答里一个 plot 块 → 出现 `.plot-figure`，内部有 `<svg>`，曲线数量对；
2. 同一答案两个 plot 块 → 只请求一次 `jxg.js`（网络计数）；
3. 非法 JSON / 未知函数 → `.plot-error` 显示原因，原代码块仍在；
4. 切换节点重渲染 → 旧 board 被销毁（`boards.length` 不增长）；
5. 主题：坐标轴/文字颜色是浅色 token；
6. 高度/宽度自适应（容器缩放后 canvas 宽度跟随）。

API：提示词里包含 plot 规则；不新增接口。

## 10. 版本与体积

- 1.4.0（minor），UI v195；
- 安装包 +1.0 MB（Windows 525 → 526 MB；APK 7.6 → 8.6 MB）；
- 文档 `docs/v195-plot.md`，README 加一张「微积分：sin x 与 x²/4」截图。

## 11. 决策点（需要你拍板）

1. **库**：按上一条结论用 JSXGraph（0.97 MB，MIT，无依赖）。如果你更在意体积，可换
   function-plot（211 KB，但只有 y=f(x)）——我会把渲染封在 `DTPlot` 适配层后面，换库只改一个文件。
2. **第一版范围**：只做 `fn`（显式函数），还是连 `param` / `implicit` 一起？（建议：`fn` + `implicit`，
   参数曲线放第二版）
3. **输出**：要不要「下载 SVG / 复制代码」按钮？（建议要，和 chem 图一致）

## 12. 实施顺序（约 2 天）

1. 半天：vendor + `loadJXG()` + `parsePlotSpec/validateSpec`；
2. 半天：`plot-figure` UI、主题、错误态、ResizeObserver；
3. 半天：提示词 + UI/API 测试；
4. 半天：文档、截图、1.4.0 打包发布。
