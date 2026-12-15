# 被「智能安全防护 / SmartScreen / 智能应用控制」拦截的原因与处理

> 现象：下载 DocTree 的 Windows 包后，双击 `DocTree.exe` 被拦截——「Windows 已保护你的电脑」
> （SmartScreen）、「智能应用控制已阻止此应用」、或 360/火绒/腾讯管家的「智能防护」弹窗。

## 为什么会被拦

DocTree 的 Windows 包**没有代码签名证书**，这是根本原因。拦截系统看三样东西：

1. **数字签名**：`DocTree.exe` 是 `NotSigned`，SmartScreen 和 Windows 11 的「智能应用控制」
   （Smart App Control）对未签名 exe 一律按不可信处理；
2. **发布者信誉**：从 GitHub Release 下载的 zip 没有「已知发布者 + 下载量」信誉，
   即使内容干净也会先被拦；
3. **版本资源**：1.4.6 及更早的包里，exe 的文件属性还是 `Electron / GitHub, Inc. / electron.exe`
   （本机 rcedit 写 PE 资源失败，打包时没改成功）。安全软件会把「一个自称 Electron 的未签名 exe」
   判成「伪装/打包器产物」，加大拦截概率；而且没有应用图标。

第三方安全软件的「智能防护」通常就是上面三点的启发式规则（未签名 + 无信誉 + 释放文件 + 启本地服务）。

## 1.4.7 起已经做了什么

- 用 `resedit`（纯 JS 改 PE 资源）给 exe 写入正确的版本信息：
  `文档树 DocTree / DocTree / 1.4.7.0 / DocTree.exe`，不再是 `Electron / GitHub, Inc.`；
- 写入 6 个尺寸的应用图标（16–256），不再是 Electron 默认图标；
- 本地打包（`pack-local.ps1`）、`dist.ps1` 和 CI 的 Windows job 都会自动执行这一步；
- 仍然**未签名**——签名需要购买代码签名证书，不在本次修复范围。

## 用户侧临时处理

### SmartScreen（Windows 10/11）
1. 右键 zip → 属性 → 勾选「解除锁定」→ 确定，再解压；
2. 双击 exe，出现「Windows 已保护你的电脑」→ 点「更多信息」→「仍要运行」。

### 智能应用控制（Smart App Control，Win11）
设置 → 隐私和安全性 → Windows 安全中心 → 应用和浏览器控制 → 智能应用控制。
它只信任签名应用，关掉后才能运行（关掉后需重装系统才能重新开启，微软的说明如此，谨慎）。
对未签名应用没有「仅此一次」的放行入口。

### Defender / 第三方安全软件
- Windows 安全中心 → 病毒和威胁防护 → 排除项 → 添加 `DocTree.exe` 所在目录；
- 360/火绒/腾讯管家：把程序加入信任区，或临时关闭「智能防护」再运行；
- 校验文件完整性（`SHA256SUMS.txt`）后，再把误报提交给厂商：
  <https://www.microsoft.com/en-us/wdsi/filesubmission>。

## 发布方要彻底解决，只有两条路

1. **买代码签名证书**：OV 证书（约 $200–400/年）签名后 SmartScreen 仍要积累下载信誉；
   EV 证书（约 $300–600/年）可立即获得 SmartScreen 信誉，智能应用控制也放行；
2. **分发渠道 + 信誉**：固定发布者、稳定下载量、把误报提交给各家安全厂商后台。

在这些做到之前，建议在 README 里保留「未签名」提示和校验值，让用户自行确认来源。
