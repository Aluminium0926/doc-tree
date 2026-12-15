# DocTree v1.4.7（UI v202）

> 针对「被 SmartScreen / 智能应用控制 / 安全软件智能防护拦截」的加固：
> exe 写入正确的版本资源与应用图标，不再是 `Electron / GitHub, Inc.` + 默认图标。

## 下载

| 平台 | 文件 |
|---|---|
| Windows | `DocTree-v1.4.7-win32-x64.zip`（170.6 MB） |
| Android | `DocTree-v1.4.7-android.apk`（10407） |
| 浏览器 / PWA | `DocTree-v1.4.7-web.zip` |
| macOS（arm64 / x64） | `DocTree-darwin-*.zip` / `.dmg`（CI 构建） |

## 拦截原因

1. Windows 包**没有代码签名**（NotSigned）——SmartScreen 和 Win11「智能应用控制」按不可信处理；
2. 1.4.6 及更早的 exe 版本资源仍是 `ProductName: Electron / CompanyName: GitHub, Inc. /
   OriginalFilename: electron.exe`（本机 rcedit 写 PE 资源失败，打包时没改成功），
   安全软件会把它当成「伪装成 Electron 的未签名程序」；
3. 没有应用图标，还是 Electron 默认图标；GitHub 下载的 zip 也没有发布者信誉。

## 本版修复

- 新增 `scripts/patch-exe.mjs`：用纯 JS 的 `resedit` 直接改 PE 资源（绕过 rcedit），写入
  `文档树 DocTree / DocTree / 1.4.7.0 / DocTree.exe` 与版权信息；
- 新增 `scripts/make-icon.mjs`：生成 6 个尺寸（16–256）的应用图标 `desktop/icon.ico`，并嵌进 exe；
- `pack-local.ps1`、`dist.ps1`、CI 的 Windows job 都自动执行；
- 文档 `docs/security-smartscreen.md`：SmartScreen / 智能应用控制 / Defender / 第三方安全软件的处理与
  校验方式，README 也加了入口。

## 仍然存在的限制

**没有代码签名证书**，SmartScreen 的「未知发布者」和智能应用控制的拦截不能彻底消除。
彻底解决需要购买 OV/EV 代码签名证书（EV 可立即获得 SmartScreen 信誉），或向 Microsoft 提交误报。
文档里写了用户侧的临时放行步骤。

## 测试

`npm test` → API 138/138、UI 177/177；打包后用 PowerShell 校验：
`ProductName=文档树 DocTree`、`FileVersion=1.4.7.0`、图标组 6 个尺寸。
