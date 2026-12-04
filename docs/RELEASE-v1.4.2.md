# DocTree v1.4.2（UI v197）

> 全端同步重建：Windows / Android / Web / macOS 一起出包，无功能变更（相对 1.4.1）。

## 下载

| 平台 | 文件 |
|---|---|
| Windows | `DocTree-v1.4.2-win32-x64.zip` |
| Android | `DocTree-v1.4.2-android.apk`（versionCode 10402） |
| 浏览器 / PWA | `DocTree-v1.4.2-web.zip` |
| macOS（Apple Silicon） | `DocTree-darwin-arm64.zip` / `.dmg` |
| macOS（Intel） | `DocTree-darwin-x64.zip` / `.dmg` |

macOS 包由 GitHub Actions 在 macOS runner 上构建，**未签名**：首次打开右键 → 打开，或
`xattr -dr com.apple.quarantine /Applications/DocTree.app`。

## 内容

- 与 1.4.1 相同的代码：函数图（```plot，显函数 + 隐函数）、左键拖动平移、滚轮以中心缩放；
- 四端统一重新构建，方便一次性升级所有设备；
- 测试：API 133/133、UI 167/167。
