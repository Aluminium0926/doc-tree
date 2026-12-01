# v179 · 侧栏收起/展开的过渡动画

> 版本 **UI v179 / APP 1.0.69**；测试 API **102/102**、UI **144/144**。

## 为什么之前没有动画

侧栏宽度是 grid 的三列之一：

```css
#app { grid-template-columns: var(--left) minmax(0,1fr) var(--right); transition: grid-template-columns: .22s; }
#app.collapsed { grid-template-columns: 0 minmax(0,1fr) var(--right); }
```

中间那列是 `minmax(0,1fr)`（fr 轨道）。**Chromium 不能对 fr 轨道做插值**，
所以整个 `grid-template-columns` 的过渡直接退化成瞬间跳变——规则一直在，但从来没真的动过。
更早的版本可能因为列结构不同（全是固定 px）才看起来有动画。

## 修法：过渡一个可动画的 CSS 变量

```css
@property --left { syntax: '<length>'; inherits: false; initial-value: 244px; }
#app { grid-template-columns: var(--left) minmax(0,1fr) var(--right); transition: --left .22s var(--ease); }
```

- 收起时 JS 把 `--left` 置为 `0px`（`applySavedWidths` 里无条件设置），展开时恢复保存的宽度；
- **删除** `#app.collapsed { grid-template-columns: 0 … }`，避免它和变量打架；
- 内容隐藏从 `visibility:hidden + 子元素 display:none` 改成 `opacity:0` + `#library { transition: opacity .14s }`，
  这样收起时文字是淡出、和收窄同步，不再"啪"一下消失；
- 拖动分隔条时 `#app.resizing` 仍然 `transition:none`，拖动不受影响。

## 实测（采样 `#library` 宽度，每 45ms）

```
收起：244 → 112 → 42 → 12 → 1 → 0
展开：0 → 132 → 202 → 230 → 242 → 244
```

## 测试

新增 3 条：收起出现中间宽度、展开出现中间宽度、展开后回到正常宽度（>180px）。
