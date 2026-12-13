# DocTree v1.4.6（UI v201）

> 修复两个渲染问题：**无语言标记的化学块不渲染**、**单个 `~` 被当成删除线**。

## 下载

| 平台 | 文件 |
|---|---|
| Windows | `DocTree-v1.4.6-win32-x64.zip`（170.6 MB） |
| Android | `DocTree-v1.4.6-android.apk`（10406） |
| 浏览器 / PWA | `DocTree-v1.4.6-web.zip` |
| macOS（arm64 / x64） | `DocTree-darwin-*.zip` / `.dmg`（CI 构建） |

## 修复

### 1. 化学块没有语言标记时也能识别

模型有时会写成：

````
```
label: 偶合反应 / coupling (P37)
reaction: Oc1ccccc1.C1=CC=CC=C1[N+]#N>>Oc1ccc(/N=N/c2ccccc2)cc1
conditions: pH 8~9, 0 °C
```
````

没有写 `reaction` 语言，以前会被当成普通 `text` 代码块。现在会按内容嗅探：
`label:` / `reaction:`（含 `>>`）/ `smiles:` / `fischer:` / `rows:` 开头，或单行 SMILES，
即使是空语言 / `text` 块也会转成化学图；`python` 等明确语言的块不会被误判。

### 2. 单个 `~` 不再触发删除线

`marked` 的 GFM 把**单个** `~...~` 也当删除线，于是
「pH 8~9 的作用 … 最佳 pH 7~10」会把两个 `~` 之间的整段划掉（截图里文字被划掉就是这个）。
现在渲染前把孤立的 `~` 转义成字面量：

- `pH 8~9`、`pH 7~10` 正常显示；
- 真正的 `~~删除线~~` 仍然生效；
- 行内代码里的 `~` 不动、代码块（先被抽走）也不受影响。

## 测试

UI 新增 6 条：无语言化学块识别、python 不误判、`8~9` 不划线、`~~` 仍生效、行内代码 `~`、化学块真实渲染（≥2 个结构）。
`npm test` → API 138/138、UI **177/177**。
