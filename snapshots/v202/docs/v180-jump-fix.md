# v180 · 树视图点块定位（真正的根因）

> 版本 **UI v180 / APP 1.0.70**；测试 API **102/102**、UI **146/146**。

用户实测「点块还是不定位」。复现后发现是**三个问题叠在一起**，v178 只做了"点块 → 关闭树视图"这一半。

## 1. 滚动被 `renderTree` 的「保持滚动」撤销

```js
closeTreeView()
renderTree()                     // ← 内部 requestAnimationFrame 会把 scrollTop 还原成旧值
el.scrollIntoView({ block: 'center' })
```

`renderTree({ preserve: true })`（默认）在下一帧 `treeRoot.scrollTop = prevTop`，
把我们刚做的定位直接冲掉，所以视口纹丝不动。

**修法**：定位时用 `renderTree({ preserve: false })`，并在 `requestAnimationFrame` 里再滚动。

## 2. `.node` 比卡片大得多，`scrollIntoView` 居中的是「整棵子树」

`.node` 元素包着自己的 `.node-card` **和整个子树的 `.children`**。
一条 20 层追问链的根节点高度约 2255px，对 `.node` 做 `scrollIntoView({block:'center'})`
会让整棵子树居中，卡片本身反而跑到视口外（实测 `elTop = -751`）。

**修法**：滚动的目标改成 `el.querySelector(':scope > .node-card')`。

## 3. 高亮是隐形的

`.tv-flash { animation: tvflash … }` 作用在 `.node` 上，但 `.node` / `.node-card` 都是透明背景，
动画的 `background` 根本看不见。

**修法**：动画改到 `.node-card`，并加 `box-shadow` 描边脉冲（1.3 秒）。

## 实测

点第 15 个块（深层节点）：树视图关闭，`#tree` 滚到 1186，卡片落在视口 y=317，高亮可见 ✓
从底部点第一个块：`scrollTop` 从 4000+ 回到 0，卡片在视口内 ✓

## 测试

UI 新增/加强 4 条：滚回对应回答、目标卡片在视口内、高亮在卡片上、树视图关闭。
