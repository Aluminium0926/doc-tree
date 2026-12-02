# DocTree v1.3.0（UI v194）

> 只保留浅色主题，深色模式移除；界面和截图全部统一为浅色。

## 下载

| 平台 | 文件 |
|---|---|
| Windows | `DocTree-v1.3.0-win32-x64.zip` |
| Android | `DocTree-v1.3.0-android.apk`（versionCode 10300） |
| 浏览器 / PWA | `DocTree-v1.3.0-web.zip` |

校验值见 `SHA256SUMS.txt`。

## 变更

- **移除深色主题**：`theme.js` 固定输出浅色，忽略历史设置里的 `mode`；「页面配色」里不再有深/浅切换，
  主色、渐变、透明度、字号行宽照常可用。
- **配色兜底**：`style.css` 的 `:root` 改为浅色 token，JS 未执行时也不会闪黑。
- **代码高亮**固定 `atom-one-light`，`meta theme-color` 改为 `#f7f8fc`。
- **README 截图**全部换成浅色版本（主界面 / 树状图 / Python / 有机反应）。

## 测试

UI 断言改为「固定浅色 + 背景亮度 ≥ 90%」。`npm test` → API 130/130、UI 154/154。
