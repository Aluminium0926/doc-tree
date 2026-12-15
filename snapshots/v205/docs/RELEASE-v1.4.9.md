# DocTree v1.4.9（UI v204）

> 修复：裸 SMILES 直接写在 ```text 块里时不会被识别成化学结构图。

## 下载

| 平台 | 文件 |
|---|---|
| Windows | `DocTree-v1.4.9-win32-x64.zip`（170.6 MB） |
| Android | `DocTree-v1.4.9-android.apk`（10409） |
| 浏览器 / PWA | `DocTree-v1.4.9-web.zip` |
| macOS（arm64 / x64） | `DocTree-darwin-*.zip` / `.dmg`（CI 构建） |

## 原因

模型把 `[NH3+]CC(=O)O` 这种**只有 SMILES、没有字段**的内容写在 ```text（或空语言）围栏里。
v1.4.6 的化学块嗅探只认 `label:/reaction:/smiles:/fischer:/rows:` 这类字段行，单行裸 SMILES
没有字段就直接跳过 → 原样显示成 text 代码卡片。

## 修复

- 空语言 / `text` / `plaintext` / `txt` 块里如果只有一行、形态像 SMILES（`looksLikeSmiles`），
  也进入候选；
- **必须 RDKit 试解析成功才替换**：解析失败（普通英文、`(a)` 之类）仍保留原代码块，
  不会把普通文本变成报错图；
- 单字母/两字母的纯字母行（`C`、`O`、`Cl`）不当分子处理，避免误伤；
- `enhanceChemBlocks` 改为 async（嗅探候选需要等 RDKit），调用方本来就是 fire-and-forget，无需改。

## 测试

UI 新增 2 条（总 179）：
- `text` 块里的 `[NH3+]CC(=O)O`、`CCO` → 渲染成结构图（2 张、状态 done、含 SVG）；
- `hello world`、`(a)` → 仍保留代码块。

`npm test` → 并发 4/4、API 138/138、UI **179/179**。
