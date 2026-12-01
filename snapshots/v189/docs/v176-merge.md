# v176 · 把 Fischer + 模块拆分合并回主线（v171 之上）

> 分支：`v176`（从 master v171 切出）；版本 **UI v176 / APP 1.0.66**；测试 **API 91 + UI 124**。

## 为什么是 v176 不是 v172

另一条线已经在主线发布了 **v171 / 1.0.61**（杂原子符号 0.85× 放大）。
本分支原来在副本里用到 v172–v175，直接合并会撞号，所以整体重编号为 **v176 / 1.0.66**。

## 合并了什么

| 来源 | 内容 |
|---|---|
| 副本 v171 | `modules/state.js`、`ui.js`、`search.js`、`tree.js`（app.js 3155→2570 行） |
| 副本 v172–v175 | Fischer 投影渲染（自绘 SVG、显式 rows、横竖等长、左侧基团反序、键对准成键原子、自动上下标） |
| 副本 v171 | `.github/workflows/test.yml`（API+UI） |
| 主线 v171 | 保留：杂原子 `fixedFontSize = bond*0.85` + `additionalAtomLabelPadding 0.08` |

## chem.js 的合并方式

主线 v171 与副本改的是**同一个文件**，用三方合并处理：

```
base   = v170 chem.js
theirs = 主线 v171 chem.js（杂原子 0.85）
mine   = 副本 v175 chem.js（Fischer）
```

10 处冲突全部是「同一位置，我方是新增」：9 处取 Fischer 侧，1 处（`drawSingle` 的绘制选项）取主线侧。
合并后：`fixedFontSize` 与 `FISCHER_UNIT / chemFormulaMarkup / drawFischer` 并存，语法与测试通过。

## 验证

- 语法检查：app / chem / 四个新模块 / context / server 全部 OK
- `npm test`：**API 91/91、UI 124/124**
- `npm run mobile` 重建 `mobile/www`

## 还没做

- 合并进 master、部署安装版（当前安装版仍是主线 v171 / 1.0.61）
- 用 v176 重打便携包（主线已有 `scripts/dist.ps1` + `pack-dist.mjs`，是本地 Electron 组装，不依赖联网下载）
- 第 1 项里 `app.js` 剩下的 PDF 视图/文档库/提问管线/设置还没拆
