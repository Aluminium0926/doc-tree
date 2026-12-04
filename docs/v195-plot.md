# v195 · 回答里画函数图（```plot 块）

> 版本 **UI v195 / APP 1.4.0**；API 133/133、UI 162/162。

## 用法

模型回答里写 ```plot 代码块，内容是 JSON：

```plot
{
  "x": [-6, 6],
  "y": [-2, 4],
  "title": "y = sin x 与 y = x²/4",
  "curves": [
    { "fn": "sin(x)", "label": "y = sin x" },
    { "fn": "x^2 / 4", "label": "y = x²/4" }
  ]
}
```

隐函数：

```plot
{ "x": [-4, 4], "y": [-4, 4], "curves": [ { "eq": "x^2 + y^2 = 4", "label": "圆" } ] }
```

点集：`{ "type": "points", "points": [[0, 0, "O"], [1, 2, "A"]] }`。

## 实现

- `public/plot.js`：`parsePlotSpec` → `validateSpec` → `enhancePlotBlocks`；
- **懒加载** `public/vendor/jsxgraph/jxg.js`（1.14.3，MIT，0.97 MB），首次出现 plot 块才注入，
  多个块共享一个 Promise；
- 渲染成 `<figure class="plot-figure">`：JSXGraph board + 图例 + 工具栏（重置视图 / 复制代码 / 下载 SVG）；
- 浅色主题：坐标轴 `#94a3b8`、网格 `#e2e8f0`、色板 `#6d8dff #f59e0b #10b981 …`；
- `ResizeObserver` 跟随容器宽度；
- 切节点/重渲染时 `disposeStale()` 释放旧 board。

## 安全

- 表达式**不 eval**：只接受白名单函数（sin/cos/tan/exp/log/sqrt/abs/pow/min/max/PI/E），
  字符集限制，长度 ≤ 300，交给 JSXGraph 编译；
- 显式拒绝引号、方括号、分号、点号属性访问；
- 非法 JSON / 未知函数 → 显示「图表配置有误：…」，并保留原始代码块。

## 测试

UI 新增 8 条：渲染两张图、曲线颜色、隐函数、图例、非法表达式降级、保留源码、只加载一次、释放旧 board。
API 新增 2 条：系统提示词包含显函数/隐函数写法。
