# DocTree（文档树）项目交接文档

> 交接日期：2026-12-16 · 交接版本：**v1.4.11（UI v206）** · 许可/用途：个人/自用工具，公开仓库
> GitHub：<https://github.com/Aluminium0926/doc-tree>（默认分支 `main` 是旧历史；开发线在 `master`，发布 tag `v171`…`v206`）

本文写给**接手这个项目的人**：它是什么、现在什么状态、代码怎么读、怎么构建发布、已知坑和待办。读完这份文档 + 仓库根 `README.md`，基本可以独立维护。

---

## 1. 一句话

**DocTree（文档树）是一个本地优先的文档阅读器：导入 PDF / Word / PPTX / Markdown / TXT / 图片，边读边划词提问，每个回答是追问树上的一个节点，可以继续划词分叉。**

- 不用付模型服务费：填自己的 OpenAI 兼容 Key（默认 DeepSeek `deepseek-flash`）即可；
- 数据全部在本机（`%APPDATA%\文档树`），无账号、无云同步；
- 四端：Windows 桌面（Electron）、macOS（Electron，CI 构建）、Android（WebView APK）、浏览器/PWA；
- 纯原生 JS 前端（无框架、无构建步骤），Node 原生 HTTP 后端，视觉/数学/化学/函数图都在前端离线渲染。

---

## 2. 5 分钟上手

### 2.1 直接用安装包（推荐给使用者）

| 平台 | 文件（GitHub Release 最新：v1.4.11 / tag `v206`） |
|---|---|
| Windows | `DocTree-v1.4.11-win32-x64.zip`（170.6 MB，解压运行 `DocTree.exe`） |
| macOS arm64 | `DocTree-darwin-arm64.zip`（交叉构建，未签名；本次未生成 dmg） |
| macOS x64 | `DocTree-darwin-x64.zip`（交叉构建，未签名；本次未生成 dmg） |
| Android | `DocTree-v1.4.11-android.apk`（versionCode 10411） |
| Web / PWA | `DocTree-v1.4.11-web.zip`（静态站点，可放任意静态服务器 / GitHub Pages） |

所有资产都有 `SHA256SUMS.txt`。**Windows/macOS 包未签名**，SmartScreen / 智能应用控制 / 安全软件可能会拦，处理方式见 [`docs/security-smartscreen.md`](docs/security-smartscreen.md)。

### 2.2 从源码跑（开发）

环境：Node 22（建议）、npm；Windows 下 UI 测试需要本机 Chrome（`C:/Program Files/Google/Chrome/Application/chrome.exe`）。

```bash
cd 02-DocTree文档树/doc-tree
npm ci --legacy-peer-deps        # 必须加 --legacy-peer-deps（pdfjs 版本 peer 冲突）
npm start                        # 浏览器打开 http://127.0.0.1:4317
npm run app                      # Electron 桌面壳
npm test                         # 并发 4 条 + API 148 条 + UI 179 条（UI 用 puppeteer-core 驱动系统 Chrome，headless）
```

### 2.3 第一次使用要做的

1. 打开应用 → 右上角设置（齿轮）→ 填 `Base URL`、`API Key`、`Model`（如 DeepSeek：`https://api.deepseek.com/v1`、`deepseek-flash`）；
2. 左侧「+ 导入文档」选文件；或多个文件「+ 建组」（组内共享一棵追问树）；
3. 阅读时划词 → 右下输入框出现选区 → 提问；回答节点会出现在右侧追问树，可继续在回答里划词追问；
4. 顶部「树状图」按钮可看全树（节点用模型总结的短标题）；「短标题」是后台用模型生成的（`lib/services/shorten.mjs`，需要 Key）。

---

## 3. 当前状态快照（交接时）

| 项 | 值 |
|---|---|
| 版本 | `package.json` = 1.4.11；`UI_VERSION` = v206；最新 tag `v206`；最新 Release <https://github.com/Aluminium0926/doc-tree/releases/tag/v206> |
| 工作分支 | `master`（本地 + origin）。**远端默认分支仍是 `main`**，`main` 是无关的旧历史（1.0.0–1.0.12），两者没有共同祖先（见 §12.7） |
| 测试 | 并发 **4/4**、原 API **148/148**、v204 API **110/110**、模型请求 **49/49**、原 UI **179/179**、v204 UI **66/66**、移动 Web **80/80**（`npm test`，合计 636 项）；CI `test.yml` 全绿 |
| 安装包（v1.4.11） | Windows 解压 401.5 MB / zip 170.6 MiB；Android 7.6 MiB；Web 7.5 MiB；macOS zip 约 145–149 MB / dmg 约 169–174 MB（MiB） |
| 本机数据（示例实例） | `%APPDATA%\文档树`：docs 63 篇、trees 36 棵、files 63 个、组 9 个（你的实例数据，不要随代码提交） |
| 包体优化 | v1.4.5 起做了依赖裁剪（见 §12）；仍可优化点见 §15 |
| 安装版 | 本机 `%LOCALAPPDATA%\Programs\DocTree` 已更新到 1.4.11 文件并重启验证 |

---

## 4. 功能地图（按用户使用流程）

### 4.1 导入与阅读
- 支持格式：`.pdf .docx .doc .md .markdown .txt .pptx .ppt .png .jpg .jpeg .webp .gif .bmp`
- 导入逻辑（`lib/extract.mjs` + `lib/routes/docs.mjs`）：
  - PDF：pdfjs 文本层抽取；扫描页（无文字层）走页图 + 视觉模型；
  - Word：mammoth；PPT/PPTX：系统 LibreOffice（`lib/office.mjs`）或 `@aiden0z/pptx-renderer`（dev 工具）；
  - 图片：直接作为页图，OCR 走模型；
  - 同一文件（sha256）重复导入会**复用旧文档**（保留提问树），不会新建重复项；
  - 源文件保存在 `data/files/<id><ext>`，可「彻底删除」清掉全部。
- 阅读器：PDF.js 渲染（`public/vendor/pdf.min.mjs` + worker），缩放/翻页/搜索/高亮/框选截图/粘贴图片提问。
- 分组：同一组文档共享提问树/上下文；组可重命名、合并、解散（`lib/store.mjs`）。

### 4.2 划词提问与追问树
- 锚点（anchor）：`{ kind: 'doc'|'page'|'selection'|'answer'|'image', page, quote, free? }`
- 每个提问是一个 node：`question / answer / reasoning / model / createdAt / parentId / docId / anchor / short / shortV / usage / sources`。
- 追问：选中回答里的文字（`kind:'answer'`）或整页/自由提问；同一棵树里保留层级。
- 侧面栏：追问树节点渲染（`public/modules/tree.js`），流式输出（SSE）；可中断、可继续（`/api/ask/resume`）、可删除节点（级联删除子节点）、可复制回答。
- **提问历史注入（v1.4.4）**：每次提问会把整棵树（除当前节点）整理成【提问历史】索引（`[页码] 短标题 ｜ 问：原问题`，缩进表示层级，最多 80 条）放进上下文；问题里出现「总结/梳理/回顾/框架/提问过/历史」等词时追加汇总指令。这是模型「看得到此前提问」的关键。
- 短标题：`lib/services/shorten.mjs` 用模型把节点问题压缩成 ≤16 字知识点标题，`shortV:2`；两阶段（读缓存 → 生成 → 写回），并发用 `store.updateTree` 串行队列避免覆盖。
- 树状图（`public/modules/tree.js` + `public/app.js`）：`#btn-treeview`，SVG/卡片布局、缩放平移、点节点定位回右侧回答（`jumpToNode`）。

### 4.3 模型增强渲染（回答里的特殊代码块）
这些都在前端离线渲染（`public/vendor/` 里也有依赖）：

| 块 | 语言标记 | 实现 | 说明 |
|---|---|---|---|
| 化学结构 | `smiles` | `public/chem.js` + RDKit WASM（`public/vendor/rdkit`） | 单个分子、Fischer 投影（`fischer`）、反应式（`reaction` / `smiles` 中的 `>>`） |
| 反应式 | `reaction` | 同上 | `reaction:` 行 + `reagents:`/`conditions:`，箭头试剂/条件自动上下标（`chemFormulaHtml`） |
| 函数图 | `plot` | `public/plot.js` + JSXGraph 1.14.3（`public/vendor/jsxgraph`，懒加载） | JSON 描述：`fn`（显函数）、`eq`（隐函数）、`points`；左键拖动平移、滚轮**以画布中心**缩放；解析校验白名单，不 eval |
| 代码 | 任意语言 | `public/modules/markdown.js` + highlight.js | 代码卡片带复制/下载 |
| 数学公式 | `$...$` / `$$...$$` / `\ce{}` | KaTeX + mhchem | 先抽走公式再渲染 Markdown |
| 表格/列表 | Markdown | `marked`（gfm） | — |

注意的兼容性（踩过的坑，见 commit 历史）：
- 模型经常把化学块写成**无语言围栏**或 `text`：v1.4.6 起 `enhanceChemBlocks` 会按内容嗅探（`label:`/`reaction:`+`>>`/`smiles:`/`fischer:`/`rows:`/单行 SMILES），`python` 等明确语言不参与；
- `marked` 的 GFM 把**单个 `~`** 也当删除线（`pH 8~9 … pH 7~10` 会把中间整段划掉）：v1.4.6 起渲染前转义孤立 `~`（`~~删除线~~` 保留、行内代码/代码块不动）；
- 模型把 `## 标题` 写在句尾：v1.4.3 起在 fences 抽走后把句中 `##`–`######` 拆成独立标题；
- 公式/化学公式里的上下标：`O2` 之类由 `chemFormulaHtml` 处理。

### 4.4 工具与联网
模型可用工具（`lib/context.mjs` `TOOL_SPECS` + `lib/llm.mjs` 工具循环）：
`read_page(page, doc?)`、`read_pages(from,to)`、`read_page_image(page,doc?)`、`search_docs(query,doc?)`、`list_docs()`；开启联网时额外挂 `web_search` / `web_fetch`（`lib/websearch.mjs`）。
- `read_page`/`read_pages` 遇到**没有文字层的页**会自动附带页图（`lib/services/ask.mjs`），最多 3 张/轮；
- 页图渲染：`lib/render.mjs` `renderPageImage`（pdf-to-img + `@napi-rs/canvas`），带缓存与句柄复用；
- 联网搜索来源会写进节点 `sources` 并 SSE 通知前端（`addSources`）。

### 4.5 其他
- 导出：`GET /api/export/:id`（Markdown）。v1.4.10 起每个节点导出：**完整引用 + 定位（第 N 页/全文/追问/选区/图片）+ 完整问题 + 知识点短标题 + 完整思考过程（blockquote）+ 完整答案**；层级缩进保留；`treeToMarkdown` 在 `lib/context.mjs`，Web/桌面/移动端共用（移动端打包时复制）。
- 文档隐藏/恢复/彻底删除；用户附加指令（`/api/instruction`）；高亮（`/api/highlights`）；
- 主题：**固定浅色**（v1.3.0 起移除深色模式、`theme.js` 忽略历史 `mode`），主色/渐变/透明度可调；
- 移动端：`mobile/build.mjs` 打 `mobile/www`（PWA + Android WebView 壳）；`mobile/build-apk.ps1` 用本机 Android SDK（`C:\dt-sdk`）打包；调试签名 keystore `mobile/debug.keystore`；
- 桌面壳 `desktop/main.cjs`：同进程起本地 server，端口 43171，`sandbox: true`、无 preload、CSP 限制；单实例锁；日志 `%APPDATA%\文档树\desktop.log`、`server.log`。

---

## 5. 系统架构

```
┌──────────────────────── 浏览器 / Electron 渲染层（无框架） ────────────────────────┐
│ public/index.html + app.js（主界面）                                                │
│ public/modules/{state,api,sse,ui,util,markdown,tree,search}.js                       │
│ public/{chem,plot,theme}.js  + public/vendor/{pdfjs,rdkit,katex,jsxgraph,highlight,marked} │
└───────────────────────────────┬───────────────────────────────────────────────────┘
                                │ HTTP + SSE（同源，127.0.0.1）
┌───────────────────────────────▼───────────────────────────────────────────────────┐
│ server.mjs（只做路由）→ lib/routes/{state,docs,groups,nodes,ask}.mjs                │
│   lib/services/{ask,shorten}.mjs    lib/llm.mjs（OpenAI/Anthropic 双协议 + 工具循环）    │
│   lib/context.mjs（prompt 组装）    lib/extract.mjs（PDF/DOCX/PPTX 文本）              │
│   lib/render.mjs（页图）            lib/office.mjs（LibreOffice 转换）                 │
│   lib/websearch.mjs                 lib/store.mjs（JSON 存储 + 串行写队列）             │
└───────────────────────────────┬───────────────────────────────────────────────────┘
                                │ 文件系统（一次性读/写、原子 rename）
                 %APPDATA%\文档树\ {docs,trees,files,groups.json,flags.json,config.json}
                 ↑ Electron main.cjs 设置 userData；浏览器版用 DOCTREE_DATA 或仓库 data/
```

### 5.1 一次提问的请求流（`lib/services/ask.mjs` + `lib/llm.mjs`）
1. `POST /api/ask`（JSON：docId、question、anchor、可选 image/instructions/web）→ 构造/取节点 node → 保存树；
2. 组装 prompt（`buildAskMessages`，`lib/context.mjs`）：
   - system：渲染规则（Markdown、化学块、plot 块、工具、提问历史提示等）；
   - user 稳定段：文档/组信息、摘要、指令、【提问历史】；易变段：选中上下文、页内容、相关段落、本轮问题；可带页图 dataURL；
3. `llm.streamChatWithTools` 流式调用（OpenAI 兼容或 Anthropic 格式；`resolveFormat`）；
   - 模型返回 tool_calls → 执行工具（`exec`）→ 结果回填（可带多张页图，见 `images` 数组）→ 再请求；
   - `finish_reason=length` → 自动续写（最多 2 次，续写预算 16384）；正文为空（推理烧完预算）→ 追加提醒重试一次；
   - 响应通过 SSE 事件：`reasoning` / `delta` / `tool` / `web` / `error` / `done`。
4. 停止：前端 abort → 服务端把已写内容落盘（`resume` 可续写）；
5. 回答结束：写回 tree（`updateTree` 串行）、截思考过程（上限 10 万字，超出注明截断）。

### 5.2 关键机制
- **并发写保护**：`store.updateTree(id, mutate)` 内部有 `treeWriteQueue`（v1.4.8 起按键为**解析后的树物理路径**，同组不同文档共享队列；`runAsk` 结束只合并回答字段、`deleteNode` 也走队列）——修过「短标题并发覆盖答案」「已删节点被流式回答复活」「组内互相覆盖」；回归测试 `scripts/test-tree-write.mjs`；
- **原子写**：`saveDoc/saveTree/store` 用 `.tmp` + rename（测试断言无残留 `.tmp`）；
- **短标题竞态**：`/api/node/shorten` 两阶段（先读缓存，再生成，再写入时复核），客户端 `backfillShorts` 只补 `shortV !== 2`；
- **页图限流**：一次回答最多 3 张页图（`MAX_PAGE_IMAGES`），`pageImage` 配置 `auto/always/never`；
- **提示词缓存**：system 固定 + user 稳定段（`_stableText`）带 cache_control（Anthropic）；DeepSeek 前缀缓存友好；
- **历史索引**：`questionHistory()` 最多 80 条，summary 意图（问题含 总结/梳理/回顾/框架/归纳/都问/提问过/之前的问题/历史）额外带原问题并追加汇总指令。

---

## 6. 代码地图（仓库根 = `02-DocTree文档树/doc-tree`）

| 路径 | 作用 |
|---|---|
| `server.mjs` | 唯一入口：静态文件 + `/api/*` 路由表（约 30 个接口）、SSE、CORS/CSRF 简单守卫（`x-doctree-client`）、端口 `PORT`（默认 4317） |
| `desktop/main.cjs` | Electron 主进程：单实例、窗口、菜单、启动内置 server（43171）、数据目录= `app.getPath('userData')`、日志 |
| `lib/store.mjs` | 数据层：doc/tree/group/flags 读写、文件存储、原子写、`updateTree` 队列、`mergeGroups`/`dissolveGroup` |
| `lib/extract.mjs` | 文本抽取：PDF（pdfjs 单版本解析）、DOCX（mammoth）、PPTX/PPT（office）、MD/TXT；`SUPPORTED_EXT` |
| `lib/llm.mjs` | 模型客户端：`chat`（非流式）、`streamChat`（带续写/重试）、`streamChatWithTools`（工具循环）、OpenAI/Anthropic 协议、图片、thinking 参数 |
| `lib/context.mjs` | prompt 组装：system 规则、模式规则、文档/摘要/指令/提问历史、相关段落、工具说明；`treeToMarkdown` |
| `lib/services/ask.mjs` | 提问主流程：图片、页图、工具执行、SSE 回调、保存/续写/错误兜底 |
| `lib/services/shorten.mjs` | 节点短标题（≤16 字知识点）：prompt、`cleanShort`、`isGenericShort`、预算 `[400,1200]`、`SHORT_VERSION=2` |
| `lib/routes/*.mjs` | 路由处理：state/config/flags/usage、docs（导入/隐藏/恢复/删除/文件/导出）、groups、nodes（shorten/delete）、ask（ask/resume/instruction/highlights） |
| `lib/render.mjs` | 页图渲染（pdf-to-img + @napi-rs/canvas，LRU 缓存、句柄复用） |
| `lib/office.mjs` | 调系统 LibreOffice（`soffice`）转 PDF/文本；`lib/websearch.mjs` 联网搜索/抓取 |
| `lib/ids.mjs` | id 生成与校验 |
| `public/app.js` | 主界面逻辑（约 2500+ 行，仍偏大）：布局、侧栏、阅读器、提问框、主题、设置、快捷键等 |
| `public/modules/state.js` | `S` 状态 + 版本常量（`UI_VERSION`/`APP_VERSION` 由 bump 脚本写入） |
| `public/modules/api.js` / `sse.js` | fetch 封装 / SSE 解析 |
| `public/modules/markdown.js` | `renderMarkdown`（marked + KaTeX + 代码卡片 + 行内标题/波浪线规范化）+ `enhanceCodeBlocks` |
| `public/modules/tree.js` | 追问树渲染、节点操作、树视图、定位（jump）、短标题回填 |
| `public/modules/search.js` / `ui.js` / `util.js` | 搜索高亮 / toast 等 UI 小件 / 工具函数 |
| `public/chem.js` | 化学块解析、RDKit 渲染（SMILES/reaction/fischer）、svg 生成、公式上下标、无语言嗅探 |
| `public/plot.js` | ```plot：JSON 解析/校验、JSXGraph 懒加载、渲染、平移/中心缩放、导出 SVG、销毁 |
| `public/theme.js` | 浅色主题 token 生成（固定 light）、主色/渐变/透明度 |
| `public/style.css` | 全部样式（约 1300+ 行） |
| `public/vendor/` | 离线第三方：pdfjs（viewer 用）、rdkit、katex、highlight、marked、jsxgraph、cmaps |
| `mobile/` | `build.mjs` 打包 `www`；`src/bootstrap.js` 等移动入口；`android/`（WebView 壳 + 清单）；`build-apk.ps1`；`manifest.webmanifest`、`sw.js` |
| `scripts/` | 测试、打包、版本、图标、exe 补丁、清理历史（`_archive` 可忽略） |
| `docs/` | 91 份版本说明/设计文档（v15x–v20x + `RELEASE-v1.4.x.md` + `security-smartscreen.md` + 图） |
| `snapshots/` | 每个发布版本的源码快照（保留最近 v195–v206 + 若干早期的） |
| `data/` | 开发版默认数据（gitignored，含开发用旧 Key，**不要随包分发**） |
| `release/` | 构建产物（当前版本 zip/apk + `DocTree-win32-x64/` + `SHA256SUMS.txt`） |
| `.github/workflows/` | `test.yml`（push/PR 跑 API+UI）、`release.yml`（tag `v*`：Windows/macOS/Web 构建 + 挂 Release）、`build-macos.yml`（`mac-*` tag / 手动） |

关键脚本：
- `scripts/bump-version.mjs <x.y.z> <vNNN>`：改 `package.json`、`public/modules/state.js`、`app.js` 里的 `?v=`、`AndroidManifest.xml` 的 versionCode/Name（`major*10000+minor*100+patch`）；
- `scripts/pack-local.ps1`：手工 Windows 包（Electron 运行时 + `build/stage` → `release/DocTree-win32-x64`），并调用 `patch-exe.mjs` 写版本资源/图标、裁 locale/pdfjs 目录；
- `scripts/patch-exe.mjs`：用 `resedit` 改 PE 版本信息/图标（本机 `rcedit` 会报 `Unable to commit changes`，不要用 electron-packager 的 rcedit 路径）；
- `scripts/make-icon.mjs`：生成 `desktop/icon.ico`（16–256）与 `icon.png`；
- `scripts/dist.ps1`：stage（`npm ci --omit=dev`）→ electron-packager（本机 rcedit 会失败，仅 CI 可用）；
- `mobile/build-apk.ps1`：用 `C:\dt-sdk`（aapt2/d8/apksigner）打包 APK（调试签名）；
- `scripts/test-api.mjs` / `scripts/test-ui.mjs`：测试；
- `docs/RELEASE-v1.4.x.md`：发布说明；`docs/security-smartscreen.md`：Windows 拦截说明。

---

## 7. 数据目录与格式

### 7.1 位置
- Electron 安装版：`%APPDATA%\文档树`（= `app.getPath('userData')`，`productName: 文档树`）；
- 源码/dev：仓库 `data/`（可用环境变量 `DOCTREE_DATA=/path` 覆盖）；`npm start` 默认 4317；Electron 内置 43171；
- 日志：同目录 `desktop.log` / `server.log`（>2MB 轮转 `.1`）。

### 7.2 文件结构
```
%APPDATA%\文档树\
  config.json            # 模型配置（含 API Key，勿外传/勿提交）
  groups.json            # [{id,name,docIds:[...],createdAt}]
  flags.json             # 全局开关
  docs/<id>.json         # 文档元数据（pages 文本、summary、hash、ext、hidden、bytes、时间戳）
  trees/<docId|group-xxx>.json   # { schema, nodes: { <nodeId>: {...} } }
  files/<id><ext>        # 原始文件
```

- `doc` 字段：`id, title, kind(pdf/docx/md/pptx/image), pages[{no,text}], summary, hash, hidden, ext, bytes, createdAt, updatedAt`
- `node` 字段：`id, docId, parentId, anchor, question, answer, reasoning, model, createdAt, short, shortV, usage, sources, stopped, error`
- `config.json` 字段：`baseUrl, apiKey, model, apiFormat(auto/openai/anthropic), visionModel, visionBaseUrl, visionApiKey, visionFormat, effort(low/medium/high/max), temperature, pageImage(auto/always/never), comment`
- 备份：改配置前会写 `config.json.bak-orca-<时间戳>`；数据备份靠复制整个目录（`docs/trees/files/groups.json/flags.json/config.json`）。

> 安全提醒：`config.json` 里有真实 API Key，**不要提交/打包/发给别人**。仓库当前 `data/`（gitignored）与安装目录 `resources/app/data/config.json` 里曾带一把旧的 `sk-4cc9…f91f`（2026-12-02 前），发布 zip 已不含 `data/`；若曾经对外发过带 data 的包或备份，请到 DeepSeek 控制台**吊销并换新 Key**。

### 7.3 备份/迁移/重置
- 迁移：复制整个 `%APPDATA%\文档树`（除 Cache/Code Cache 等可重建）；
- 重置：退出应用 → 重命名/删除该目录（或只删 `Cache`/`Code Cache`，不会丢文档）；
- 恢复单个文档：把 `<id>.json` + `files/<id><ext>` + 对应 `trees/<id>.json` 放回即可；
- 导入重复文件会自动复用旧文档（sha256），不会丢树。

---

## 8. 模型与提示词（接手必读）

### 8.1 配置与默认
- 默认 `deepseek-flash`（`effort` 配置挡位；本机曾用 high），`apiFormat: auto`（按 baseUrl 解析 OpenAI 兼容或 Anthropic）；
- 视觉默认复用主 Key（`visionApiKey` 空时）；`pageImage: auto` 表示首问附当前页、工具读页遇到无文字层才补图；
- OpenAI 兼容：`/chat/completions`（流式，`stream_options.include_usage`）；Anthropic：`/v1/messages`（带 cache_control）。

### 8.2 工具循环（`lib/llm.mjs` `streamChatWithTools`）
- 最多 6 轮（`maxRounds=6`）；
- 工具结果文本 + 可选图片（OpenAI 走独立 user 消息 `image_url`；Anthropic 走 `tool_result` 的 image block）；
- `finish_reason='length'` 且无工具调用 → 续写（`streamChat` 最多 2 次）；正文空 → 追加 EMPTY_ANSWER_NUDGE 重试；
- 输出上限：工具轮 / 最终回答 `max_tokens: 8192`（重试/续写 16384）；注意推理模型思考会吃预算，所以有「空正文重试」。

### 8.3 提示词要点（`lib/context.mjs`）
- system 固定规则：Markdown、公式 `$...$`、化学块（smiles/reaction/fischer，字段规则、RDKit 可解析、上下标）、plot 块 JSON（fn/eq/points，≤6 曲线，函数白名单）、工具说明、标题独立成行、有【提问历史】就直接用；
- 模式规则：`selection/page/free/follow`（按选区/整页/自由/追问）；
- user 稳定段（可缓存）：文档组/摘要/开头、【提问历史】、用户附加指令；易变段：本页/选区上下文、相关段落、分支（最近 4 条追问）、问题、图片；
- 短标题另有专门 prompt（`lib/services/shorten.mjs`，v2：名词短语知识点、先读答案摘要、通用词黑名单重试）。

### 8.4 成本相关（当前设计）
- 每次提问带整棵树历史索引（≤80 条，约 1–2k 字符）+ 相关段落（top 2）+ 页文本 2400 字；页图最多 3 张；
- 可以再优化的点：历史索引可缓存、相关段落减少、短标题批量生成等。

---

## 9. 构建、版本与发布（完整流程）

### 9.1 版本号规则（v1.1.0 起）
- **功能新增 → minor**（1.2.0、1.3.0、1.4.0…）
- **修 bug / 样式 / 打包 → patch**（1.4.1、1.4.6…）
- **UI tag**：每个发布递增 `vNNN`（当前 v206），只代表批次；
- 版本单一入口：`node scripts/bump-version.mjs 1.4.8 v203`（同时改 package.json、state.js、app.js cache-bust、AndroidManifest versionCode=10408/Name）。

### 9.2 每次发版 checklist
```bash
cd 02-DocTree文档树/doc-tree
node scripts/bump-version.mjs 1.4.8 v203      # 1) 版本
npm test                                       # 2) 并发 4 + API 148 + UI 179
npm run mobile                                 # 3) 移动端 www
# 4) Windows 包
rm -rf build/stage && mkdir -p build/stage
cp -r public lib desktop server.mjs package.json package-lock.json build/stage/
(cd build/stage && npm ci --omit=dev --legacy-peer-deps --no-audit --no-fund)
powershell -ExecutionPolicy Bypass -File scripts/pack-local.ps1
# 5) APK / Web / zip / 校验
powershell -ExecutionPolicy Bypass -File mobile/build-apk.ps1
cp mobile/DocTree-android.apk release/DocTree-v1.4.8-android.apk
Compress-Archive release\DocTree-win32-x64 → release/DocTree-v1.4.8-win32-x64.zip
Compress-Archive mobile\www → release/DocTree-v1.4.8-web.zip
生成 release/SHA256SUMS.txt（win zip / apk / web zip）
# 6) 文档 + 提交 + tag
docs/RELEASE-v1.4.8.md；git add -A && commit && git tag -f v203 && push master + tag
# 7) GitHub Release（CI 也会跑）
#    - CI release.yml 由 tag 触发：Windows(CI 打包)、macOS、Web 构建；
#    - Release 由本地用 REST 创建并上传 4 个资产（或等 CI 的 publish job），
#      最后删掉 CI 重复上传的 DocTree-win32-x64.zip / release-web.zip；
# 8) 部署到本机安装版（只拷文件，不动 node_modules/data）
#    %LOCALAPPDATA%\Programs\DocTree\resources\app  ← public/ lib/ server.mjs package.json
# 9) 快照 snapshots/vNNN + zip，提交
```

### 9.3 发布相关的坑（重要）
1. **rcedit 在本机失败**（`Unable to commit changes`）：本地 `electron-packager` 跑不了，所以用 `pack-local.ps1`（Electron 运行时 + stage）+ `patch-exe.mjs`（resedit 写版本信息/图标）。**不要**删掉 `scripts/patch-exe.mjs` 的调用；
2. `npm ci` 必须 `--legacy-peer-deps`（`@aiden0z/pptx-renderer` 要 pdfjs>=5<7，根依赖已是 6.x；`pdfjs-dist`、`katex` 已移到 devDependencies，生产依赖只有 6 个：`@napi-rs/canvas、@pdf-lib/fontkit、jszip、mammoth、marked、pdf-to-img`）；
3. **不要手动 rm -rf `build/stage` 后忘了 `npm ci --omit=dev`**（否则打出的包缺 `node_modules`，v1.4.3 曾踩过）；
4. 网络：`api.github.com` 的 TLS/PATCH/GraphQL 在本机经常超时——用 `curl` REST 创建 release / 上传资产，失败重试即可；`gh release create` 可能一直 TLS timeout；
5. CI 的 `release` 工作流会重复上传未版本化的 `DocTree-win32-x64.zip`、`release-web.zip`：发布后删掉这两个 asset（保留 darwin + 版本化资产 + SHA256SUMS）；
6. macOS `hdiutil: Resource temporarily unavailable` 偶发：`make-dmg.sh` 已有 3 次重试；**注意该脚本必须是 LF**（`.gitattributes` 固定 `*.sh eol=lf`，上次 python 写成 CRLF 导致 `set: pipefail` 报错、v200 重跑）；
7. 发布顺序：先本地创建 Release + 上传 4 资产，再推 tag 触发 CI；CI publish job 会挂到已有 Release；
8. Windows 包体：`pack-local.ps1` 会裁剪 `locales`（只留 zh-CN/zh-TW/en-US/en-GB）和 pdfjs 无用目录（`web/types/image_decoders`）——后续若换打包方式需保持；
9. 桌面壳端口 43171、开发 4317；两者可同时跑（数据目录不同则互不影响；相同数据目录会抢写，尽量别同时写同一份数据）。

### 9.4 CI
- `.github/workflows/test.yml`：push/PR 跑 `npm ci --legacy-peer-deps` + `npm test`；
- `.github/workflows/release.yml`：tag `v*` 触发：windows（dist.ps1 + patch-exe + zip）、macos（electron-packager + locale 裁剪 + zip/dmg）、web；publish job 用 `softprops/action-gh-release` 上传；
- `.github/workflows/build-macos.yml`：`mac-*` tag 或手动触发，只构建 macOS；
- 测试依赖系统 Chrome（`puppeteer-core`，`executablePath: C:/Program Files/Google/Chrome/Application/chrome.exe`，headless + `--no-sandbox`）；CI Linux 与本地路径不同，注意脚本里的 Chrome 路径。

---

## 10. 测试

- `npm test` = `node --test scripts/test-tree-write.mjs`（4 条：提问/续写期间短标题不丢、删节点不复活、组共享写队列）+ `scripts/test-api.mjs`（148 条，假模型 mock + 临时数据目录，覆盖：导入/文本抽取/PDF 扫描页/工具/图片/空正文重试/续写/长思考/分组/合并/短标题/历史/导出完整性/删除/原子写…）+ `scripts/test-ui.mjs`（179 条，起 mock 服务 + 真实浏览器：布局、主题浅色、Markdown/化学/绘图/页面读图、拖拽/缩放、侧栏动画、树视图、shorten、jump…）；
- 已知测试约束：UI 测试需要本机 Chrome 路径（`scripts/test-ui.mjs` 顶部）；`prefers-reduced-motion` 会跳过动画断言；测试临时目录用 `os.tmpdir()`；
- 手工验证小技巧：用 `DOCTREE_DATA=<temp>` + `PORT=4410` 起独立实例，`/api/import` 导入真实 PDF 后用 `/api/ask`（配 mock）或直接 `renderPageImage` 验证。

---

## 11. 其它需要知道的实现细节

- **渲染顺序**（`public/modules/tree.js`）：`renderMarkdown` → `enhanceChemBlocks` → `enhancePlotBlocks` → `enhanceCodeBlocks`；增强器按 `pre > code` 找块，**不要**在前端先包 `.code-card`；
- `chem.js` 的 `enhanceChemBlocks` 支持 `language-smiles|reaction|fischer`、无语言/text 嗅探、`smiles` 中有 `>>` 判 reaction；
- `plot.js`：`zoom.enabled=false`，滚轮由自身 `wheel` 监听器 `zoomAtCenter`（中心锚点，指数因子，min/max 限制 1e-4~1e7），`wheel` 事件 `preventDefault` 防页面滚动；`Dispose` 在重渲染前 `disposeStale()` 释放旧 board；
- 主题：**只有浅色**（`theme.js` 固定 light；`style.css :root` 也是浅色兜底）；主色设置存 localStorage `dt.theme`；
- 设置存 `config.json`；设置弹窗字段包括 Base URL/Key/模型/视觉模型/effort/温度/页图策略；
- 导出/导入树、清理、备份脚本在 `scripts/_archive`（历史脚本，不参与构建）；
- `start.bat` / `启动文档树.vbs` 等是本地快捷启动，非必需。

---

## 12. 已知限制 / 风险

1. **无代码签名**：Windows SmartScreen/智能应用控制会拦（v1.4.7 已修 exe 版本资源+图标，但签名仍缺；见 §14 与 `docs/security-smartscreen.md`）；macOS 包也未签名/未公证（右键打开或 `xattr -dr com.apple.quarantine`）；APK 用 debug keystore（`mobile/debug.keystore`），正式分发需换发布签名；
2. **`main` vs `master`**：远端默认分支 `main` 是无共同祖先的旧历史（1.0.0–1.0.12）；真正代码在 `master`；GitHub 首页默认显示 `main`。要统一需把默认分支切到 master 或强制覆盖 main（需确认）；README 的安装/发布链接指向 tag；
3. **密钥**：`config.json` 明文存 Key；repo `data/config.json` 与旧安装包 data 里有旧 Key（见 §7.2），建议轮换；
4. **Electron exe 元数据**：本地打包已用 `patch-exe.mjs` 写入「文档树 DocTree/1.4.11.0」+ 图标；CI 的 Windows 包也会 patch（dist.ps1 已含步骤），但 CI macOS 应用名仍由 electron-packager 设定；已安装的旧副本 exe 需重新解压新版替换；
5. **`public/app.js` 仍约 2500 行**：REFACTOR 未完成（已拆 `modules/{state,ui,search,tree}`）；
6. **MCP 不支持**：无 MCP server/client（模型工具写死 6 个）；如果要接外部数据源/给别的 agent 用，需要新做；
7. 页面读图/视觉依赖 `pageImage` 配置；`never` 时纯图页模型仍读不到（会明确提示）；
8. 联网搜索仅 DeepSeek 端点支持（`webSearch` 开关）；
9. 移动端功能面比桌面少（无部分桌面快捷键/文件系统直存）；APK 依赖 WebView 版本；
10. PDF 解析内存/性能对大文件敏感（有页图缓存与句柄 LRU 但无虚拟化渲染）；PPT 转换依赖系统 LibreOffice；
11. 版本号 `versionCode = major*10000+minor*100+patch`，bump 脚本自动算；
12. 桌面端缓存（Cache/Code Cache/GPUCache）可能占数百 MB，可删可重建；`%APPDATA%\文档树` 不要删（除缓存）。

---

## 13. 运维 / 排障速查

| 现象 | 排查 |
|---|---|
| 应用打不开 / 白屏 | 看 `%APPDATA%\文档树\desktop.log`；显卡驱动问题用快捷方式「文档树(兼容模式)」(`--disable-gpu`) |
| 端口占用 | Electron 用 43171；开发 `PORT` 环境变量；`netstat -ano | findstr 43171` |
| 模型无输出 | 看 `server.log`；确认 `config.json` Key/模型；若是推理模型空正文已自动重试；思考过长截断上限 10 万字 |
| 化学块不渲染 | 看 RDKit WASM 是否加载（CSP/`public/vendor/rdkit`）；无语言块 v1.4.6 起可嗅探；SMILES 是否合法（RDKit 报错会显示在图里） |
| 函数图不显示 | 首次需加载 `public/vendor/jsxgraph/jxg.js`（1MB）；JSON 是否符合 spec（`docs/v195-plot-plan.md`）；非法表达式会显示原因 |
| 文字被划掉 | `~` 单波浪线问题已在 v1.4.6 修；其他 Markdown 问题先看原始 `tree.nodes[id].answer` 再复现 `renderMarkdown` |
| 短标题不生成/重复生成 | `/api/node/shorten` 依赖 Key；`shortV=2` 才视为已生成；并发由 `updateTree` 串行 |
| 数据丢失/误删 | 节点删除会级联子节点；彻底删除文档会删 files/trees；恢复靠备份；`snapshots/` 是源码快照不是用户数据 |
| CI macOS 失败 | 看 job 日志；`hdiutil` 偶发已加重试；`.sh` 必须 LF；`gh`/`curl` 网络不稳时重试 |
| CI 发布出现重复资产 | 删未版本化 `DocTree-win32-x64.zip`、`release-web.zip` |
| GitHub 上小版本被覆盖 | 重打 tag 用 `git push -f origin refs/tags/vNNN`，CI 会重跑；资产需重新核对 |

---

## 14. Windows 拦截（2026-12 排查结论）

- 根因：exe **无 Authenticode 签名**，且 v1.4.6 及以前版本资源仍是 `Electron / GitHub, Inc. / electron.exe`（rcedit 本机失败未改写），还没有图标 → SmartScreen「未知发布者」/ Win11「智能应用控制」/ 安全软件「智能防护」的典型特征；
- v1.4.7：`resedit` 写入版本信息 `文档树 DocTree / DocTree / 1.4.7.0 / DocTree.exe` + 6 尺寸图标；打包链路自动执行；
- 根治需要 **EV 代码签名证书**（约 $300–600/年）或 OV（$200–400/年，需积累信誉）；可向 Microsoft 提交误报；
- 用户侧放行步骤见 [`docs/security-smartscreen.md`](docs/security-smartscreen.md)。

---

## 15. 待办 / 建议路线

**短期（低风险）**
- 补 `app.js` 剩余拆分（PDF 视图/库/输入框/设置），降低单文件复杂度；
- 版本号与 README/文档自动同步；统一 changelog（目前版本说明在 docs 里按版本散落）；
- 把 `config.json` 的 Key 改成可加密/系统密钥链存储（可选）；
- 打包加 asar（启动略快、文件数从数万降到个位数）。

**中期**
- 代码签名（Windows/macOS 安装体验）；
- 函数图扩展：参数方程 `param`、滑块 `sliders`（plan 里第二版）；
- 移动端对等：PDF 缩放、图片导入、导出；
- 搜索/高亮性能、大 PDF 渲染分页；
- 文档引用跳转（回答里的页码可点）。

**长期**
- MCP server（把 `list_docs/search_docs/read_page/get_tree` 暴露给 Claude Desktop/Cursor/其它 agent）——约半天到 1 天；
- MCP client（在提问里使用外部 MCP 工具）——1–2 天，需要子进程管理与权限确认；
- 多模型/本地模型（Ollama/OpenAI 兼容任意端点）、成本统计面板（已有 `/api/usage` 基础）。

**包体还能再瘦**
- `dxcompiler.dll` 25 MB + `vk_swiftshader.dll` 5.3 MB（DocTree 不用 WebGPU，可试删，需实机验证）；
- Electron 主程序（238 MB）、`resources.pak`、`icudtl.dat` 不可减；
- 目前 Windows 解压 401 MB / zip 170.6 MB，相比 1.4.5 前（526/208.6）已减约 24%/18%。

---

## 16. 版本历程（关键节点）

| 版本（UI） | 主题 |
|---|---|
| v152 (1.0.42) | 重构基线（本地重新 init，旧历史在 main） |
| v171 (1.0.61) | 结构拆分 `public/modules/*` |
| v176 | 合并 Fischer 投影 + 模块拆分 |
| v177 | 分组操作（重命名/合并/解散） |
| v178 | 树视图短标题 + 点击定位 |
| v179 | 侧栏过渡动画（`--left`） |
| v180–v181 | 定位修复 / 短标题 token 预算 |
| v182 | 短标题质量（名词短语、通用词黑名单、`shortV:2`） |
| v183 | 深色主题提亮（后在 v194 整体移除深色） |
| v184 | 去掉选中竖线 |
| v185 | 并发写修复（`updateTree` 队列） |
| v186 | PDF.js 版本统一（6.4.299） |
| v187 | `smiles` 块里的反应式 |
| v188 | 箭头试剂/条件上下标 |
| v189 (1.1.0) | 模型主动读纯图页（`read_page_image`） |
| v190–v193 (1.1.0–1.2.1) | 版本规则改 semver；模型空正文重试；长回答自动续写；思考过程上限 6000→10 万字 |
| v194 (1.3.0) | **移除深色主题**（只留浅色） |
| v195 (1.4.0) | **函数图 ```plot**（JSXGraph 显函数/隐函数/点集，懒加载） |
| v196 (1.4.1) | 拖动平移 + 中心缩放 |
| v197 (1.4.2) | 全端同步重建（Win/Android/Web/macOS） |
| v198 (1.4.3) | 句尾 `##` 标题自动拆行 |
| v199 (1.4.4) | **提问历史注入上下文**（汇总类问题不再说看不到历史） |
| v200 (1.4.5) | 包体瘦身（依赖裁剪 + locale + pdfjs 目录） |
| v201 (1.4.6) | 无语言化学块嗅探 + 单个 `~` 不再删除线 |
| v202 (1.4.7) | exe 版本资源/图标（resedit）+ 安全拦截说明 |
| v203 (1.4.8) | 追问树并发写修复（回答字段合并 / 组共享队列 / 删节点入队）+ 并发回归测试 |
| v204 (1.4.9) | `text`/空语言块里的裸 SMILES 也能识别（RDKit 校验后才替换） |
| v205 (1.4.10) | 追问树导出补全：思考过程 / 知识点短标题 / 所有节点页码 / 完整引用 |
| v206 (1.4.11) | 两轮审查修复：分组/摘要/高亮并发、移动端树事务与页图目标、用量去重、离线缓存作用域、鼠标侧键屏蔽 |

---

## 17. 交接清单（拿到手先做这些）

**必读文件**
- `README.md`（项目介绍、demo 图、已知限制）
- `docs/RELEASE-v1.4.11.md`（最新发布）
- `docs/security-smartscreen.md`（拦截说明）
- `docs/v195-plot-plan.md` / `docs/v195-plot.md`（函数图设计）
- `docs/v189-page-image-tool.md`、`docs/v188-arrow-subscript.md` 等（最近功能细节）
- `lib/context.mjs`、`lib/services/ask.mjs`、`lib/llm.mjs`、`public/chem.js`、`public/plot.js`、`public/modules/markdown.js`（核心逻辑）

**环境与密钥**
- 本机 Android SDK：`C:\dt-sdk`；Android 构建暂存：`C:\dt-android-build`；`mobile-build/` 是 SDK 副本（可重下）；
- 模型 Key 在 `%APPDATA%\文档树\config.json`（当前 `sk-4cc9…f91f`，**只用于本机**；交接给别人建议让对方用自己 Key；旧 Key 建议轮换）；
- GitHub 账号：`Aluminium0926`，`gh` 已登录；仓库 `Aluminium0926/doc-tree`；
- 本机 Chrome 用于 UI 测试与截图：`C:/Program Files/Google/Chrome/Application/chrome.exe`。

**不要做的事**
- 不要删 `%APPDATA%\文档树` 里的 docs/trees/files（用户数据）；清缓存只清 Cache/Code Cache/GPUCache；
- 不要把 `config.json`、`data/` 里带 Key 的文件提交或打进发布 zip；发布前检查 zip 不含 `resources/app/data/config.json`；
- 不要直接 `electron-packager` 本机打包（rcedit 会失败）；用 `scripts/pack-local.ps1`；
- 不要手改 `package.json` 版本号（用 `bump-version.mjs`）；
- 不要动 `master` 之外的远端 `main`（除非明确决定统一分支）；
- 不要改 `scripts/make-dmg.sh` 的换行（必须 LF）。

**可以立刻验证健康度的命令**
```bash
cd 02-DocTree文档树/doc-tree
npm test                                   # 期望：并发 4/4、API 148/148、UI 179/179
node -e "const p=require('./package.json');console.log(p.version)"   # 1.4.11
powershell -NoProfile -Command '$ra=Join-Path $env:LOCALAPPDATA "Programs\DocTree\resources\app"; (Get-Content (Join-Path $ra "package.json") -Raw | ConvertFrom-Json).version'   # 安装版 1.4.11
powershell -NoProfile -Command '(Get-Item "release\DocTree-win32-x64\DocTree.exe").VersionInfo | Select-Object ProductName,FileVersion'
```

---

## 18. 术语表

| 术语 | 含义 |
|---|---|
| 锚点 anchor | 一次提问绑定的位置：文档/页/选中文字/回答/图片 |
| 追问树 | 每个回答是节点，可对回答再划词追问形成子树；同一文档组共享一棵树 |
| 短标题 short | 模型为节点生成的 ≤16 字知识点标题，用于树视图 |
| 组 group | 多份文档共享上下文与树；可重命名/合并/解散 |
| 页图 pageImage | 服务端把 PDF 页渲染成 PNG 给视觉模型看（扫描页/图表） |
| 提问历史 | v1.4.4 起注入上下文的整树问题索引（最多 80 条） |
| plot | ```plot 函数图代码块（JSON，JSXGraph 渲染） |
| 页图/截图级 | `read_page_image` 工具（v189 起模型可主动读扫描页） |
| presets | 预设主题色（浅色固定） |

---

*文档由维护者在交接时整理；更细的功能/修复细节以仓库 `docs/` 里的按版本说明和 `git log` 为准（每个提交都有中文说明）。*
