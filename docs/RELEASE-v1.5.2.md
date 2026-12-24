# DocTree v1.5.2（UI v209）

> 本次为 v209 更新：Word/WordMath 公式渲染、更快的文档切换、追问树懒渲染，以及 Unicode 代理字符导致的模型请求修复。

## 下载

| 平台 | 文件 |
|---|---|
| Windows | `DocTree-win32-x64.zip`（解压运行 `DocTree.exe`） |
| macOS arm64 | `DocTree-darwin-arm64.zip` / `DocTree-darwin-arm64.dmg` |
| macOS x64 | `DocTree-darwin-x64.zip` / `DocTree-darwin-x64.dmg` |
| Web | `release-web.zip` |

Android 本次没有重新打包，继续使用 v1.4.11 的产物。

## Word / WordMath

- DOCX 中的 Office Math（OMML）公式转换为 LaTeX，使用 KaTeX 渲染。
- 行内公式和独立公式保持原位置；旧文档打开时自动升级提取结果。
- 支持分数、根号、上下标、求和/积分、矩阵、括号、重音等常见结构。

## 文档切换与追问树

- 复用已渲染的页面表面和追问树 DOM，返回文档时恢复滚动位置、当前页和高亮。
- PDF 视图缓存按文档修订号判断是否变化，避免重复传输整份文档。
- PDF 预加载、共享解析 worker、按需创建页面 canvas，降低切换延迟和内存占用。
- 追问树对大量节点启用可见区域渲染：离屏回答先显示纯文本，滚动到附近再渲染 Markdown/KaTeX。
- 修正切换文档时追问树滚动位置重置的问题。

## 知识库

- 添加/修改知识库改为在左侧文档列表中直接勾选，和建组操作一致。
- 组知识库仍在组内成员间同步；被引用文档保留提问树，知识库引用列表默认折叠。
- 修复知识库 OCR 任务生命周期、解除引用后仍写入结果、视觉模型回退等问题。

## Unicode 修复

- 修复长数学文本按 UTF-16 长度截断时切开代理对、导致 DeepSeek 返回 `unexpected end of hex escape` 的问题。
- 服务端和移动端发送模型请求前统一清理孤立代理字符。

## 测试

`npm test` 全量通过：

- 节点测试 16/16
- 原 API 148/148
- v204 API/存储 133/133
- v204 模型/请求 55/55
- 原 UI 180/180
- v204 UI 90/90
- 移动 Web 90/90

合计 **712 项通过**。
