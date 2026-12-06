# DocTree v1.4.3（UI v198）

> 补丁：修复模型把「## 标题」写在句尾时 Markdown 不识别的问题。

## 下载

| 平台 | 文件 |
|---|---|
| Windows | `DocTree-v1.4.3-win32-x64.zip` |
| Android | `DocTree-v1.4.3-android.apk`（versionCode 10403） |
| 浏览器 / PWA | `DocTree-v1.4.3-web.zip` |
| macOS（Apple Silicon） | `DocTree-darwin-arm64.zip` / `.dmg` |
| macOS（Intel） | `DocTree-darwin-x64.zip` / `.dmg` |

macOS 包未签名：首次打开右键 → 打开，或 `xattr -dr com.apple.quarantine /Applications/DocTree.app`。

## 修复

- 回答里出现「……再汇总框架。## 先说明范围」这种**标题挤在句尾**时，`##` 会原样显示成普通文字。
  现在渲染前会做归一化：句中的 `##`–`######` 自动拆成独立标题（前面补空行），
  代码块、行内代码、`C#` 这类单个 `#` 都不受影响。
- 系统提示词同步加了一条：标题必须单独成行，前面留空行。

## 测试

UI 新增 5 条：句尾标题拆行、正常标题、代码块内 `##`、`C#` 不误伤、行内代码内 `##`。
`npm test` → API 133/133、UI **172/172**。
