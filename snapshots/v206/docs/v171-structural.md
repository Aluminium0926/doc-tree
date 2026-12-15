# v171 · 结构性收尾（CI / 脚本归档 / app.js 拆模块 / 重打便携包）

> 版本：**UI v171 / APP 1.0.61**
> 在独立副本 `doc-tree-v170\` 里完成，**没有动正在用的安装版（1.0.60）和原目录**。

## 1. app.js 拆模块

| 模块 | 行数 | 内容 | 依赖 |
|---|---|---|---|
| `modules/state.js` | 40 | 全局 `S` + 版本常量 + RELEASES 常量 | 无 |
| `modules/ui.js` | 170 | `toast / setStatus / uiConfirm / confirmRemove / updateChip / paintRange / readImageForAsk / autoGrowComposer` | state, util |
| `modules/search.js` | 185 | 文档内搜索全部逻辑 + `bindSearch()` | state, util（`gotoPage` 注入） |
| `modules/tree.js` | 270 | `renderTree / nodeEl / appendNodeEl / refreshNodeEl / kidsMap / nodeDepth / syncTreeMeta / syncTreeGap / locate` | state, util, markdown, api, chem, ui（`resumeNode / currentPage / gotoPage` 注入） |
| `public/app.js` | 2570 | 主题、布局、文档库、PDF 视图、提问、设置、绑定、启动 | 上面全部 |

**app.js：3155 → 2570 行（-585）**，新增 4 个模块，依赖方向单行：
`state ← util ← ui ← tree/search ← app`，跨模块调用用 `setXxxDeps()` 注入，避免循环引用。

拆分过程中踩到的两个真 bug（都已修）：
1. `EFFORT_IDS` 漏导入 → `loadState` 抛错、界面停在“数据加载失败”（被重试逻辑吞掉了，只看到重试提示）。
2. `syncTreeGap` 留在 app.js，tree.js 调不到 → 整页白屏；已把它移进 tree.js。

## 2. GitHub Actions CI

新增 `.github/workflows/test.yml`：`windows-latest` + Node 22 + `npm ci` →
语法检查（server/app/chem/ask/main）→ `npm run test:api` → `npm run test:ui`。
Electron 验收需要真实窗口 + CDP，不进 CI（文件里写了本机跑法）。

## 3. 归档历史脚本

- `scripts/_archive/`：**658 个**历史脚本（原本 666 个 `.mjs` 散在 `scripts/`），目录已在 `.gitignore` 里，只留在本地。
- `scripts/` 根目录只保留：`test-api / test-ui / test-electron / bump-version / mock-llm / e2e / test-import / electron-lab` + 测试用 PDF/字体等素材（36 个文件）。

## 4. 重打便携包

- 副本里不再包含旧的 `release/`（原目录那份是 0.2.0 / v24 的远古构建，别再分发）。
- `npm run dist`（electron-packager）在这台机器上**跑不通**：它要联网下载对应 Electron 的 zip，
  本机没有 `%LOCALAPPDATA%\electron\Cache`，两次尝试都挂在下载上（超时/被杀）。
- 于是直接用 `node_modules/electron/dist` 里现成的运行时手工组包，产物结构与安装版一致：

```powershell
$dst = 'release\DocTree-win32-x64'
Copy-Item node_modules\electron\dist\* $dst -Recurse
Rename-Item "$dst\electron.exe" DocTree.exe
New-Item -ItemType Directory -Force "$dst\resources\app"
Copy-Item server.mjs,package.json "$dst\resources\app"
Copy-Item lib,public,desktop "$dst\resources\app" -Recurse
Remove-Item "$dst\resources\default_app.asar"
```

产物：`release\DocTree-win32-x64\DocTree.exe` + `resources\app`（1.0.61，276 个文件，367.9 MB）。
冒烟：直接跑 `resources\app\server.mjs`，`/api/state` 返回 `1.0.61` ✅。

**以后有网时**仍建议用 `npm run dist`（会带上图标/版本信息/签名流程）。

## 5. 验证

`npm test` → API **91/91**、UI **107/107**（拆每个模块后都跑过一次）。
（Electron 验收这次没跑：副本不注册快捷方式、也不启动独立窗口实例，避免和你在用的安装版抢单实例。）

## 6. 还没拆的（app.js 剩余 2570 行）

- **PDF 视图**（`renderPdf/drawPage/textLayer/缩放/翻页/截图/高亮/选择浮动条`，约 1000 行）
- **文档库**（`docRow/renderLibrary/分组/导入`，约 300 行）
- **提问管线**（`send/consumeStream/resumeNode/指令`，约 260 行）
- **设置/主题/更新检查**（约 400 行）

下一步的拆法已经验证可行：`createXxx(ctx)` 或 `setXxxDeps()` 注入 + 每步跑 `npm test`。
优先级建议：PDF 视图（最大、最容易和 UI 状态纠缠）→ 提问管线 → 文档库 → 设置。
