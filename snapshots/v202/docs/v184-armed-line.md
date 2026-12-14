# v184 · 去掉追问节点左侧的高亮竖线

> 版本 **UI v184 / APP 1.0.74**。

## 改动

`.node.armed` 表示「下一条追问会挂在这个节点上」（浮层追问时）。
原来用一条 3px 的强调色内阴影画在卡片左侧：

```css
.node.armed > .node-card { box-shadow: inset 3px 0 0 var(--accent); border-radius: 8px; }
```

v184 去掉这条竖线，只保留「问题文字变强调色」这一个提示：

```css
.node.armed > .node-card .node-q { color: var(--accent-2); }
```

## 测试

纯样式改动，`npm test` 仍为 API 112/112、UI 148/148。
