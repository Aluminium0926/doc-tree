# 手工组 Windows 便携包（不依赖 rcedit）
# 用途：electron-packager 在本机修改 exe 版本资源会失败（rcedit: Unable to commit changes），
# 退而求其次：直接用本地 Electron 运行时 + build/stage 里的应用文件组装。
# 代价：DocTree.exe 的文件属性里产品名/版本仍是 Electron（功能不受影响，应用内版本来自 state.js）。
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here
Set-Location $root

$stage = Join-Path $root 'build\stage'
if (-not (Test-Path (Join-Path $stage 'server.mjs'))) { throw 'build/stage 未就绪，先运行 scripts/dist.ps1 生成 stage' }
$electronDist = Join-Path $root 'node_modules\electron\dist'
if (-not (Test-Path (Join-Path $electronDist 'electron.exe'))) { throw '找不到本地 Electron 运行时' }
$out = Join-Path $root 'release\DocTree-win32-x64'
if (Test-Path $out) { Remove-Item $out -Recurse -Force }
New-Item -ItemType Directory -Force $out | Out-Null

Write-Host '[1/3] 复制 Electron 运行时'
Copy-Item (Join-Path $electronDist '*') $out -Recurse -Force
Rename-Item (Join-Path $out 'electron.exe') 'DocTree.exe'

Write-Host '[2/3] 复制应用文件'
$app = Join-Path $out 'resources\app'
New-Item -ItemType Directory -Force $app | Out-Null
Copy-Item (Join-Path $stage '*') $app -Recurse -Force
Remove-Item (Join-Path $out 'resources\default_app.asar') -Force -ErrorAction SilentlyContinue

Write-Host '[2/4] 写入版本资源与图标（rcedit 在本机会失败，用 resedit）'
& node (Join-Path $here 'patch-exe.mjs') (Join-Path $out 'DocTree.exe') (Join-Path $root 'desktop\icon.ico')
if ($LASTEXITCODE -ne 0) { throw 'patch-exe 失败' }

Write-Host '[3/4] 瘦身：只留常用 locale，删掉 pdfjs 运行时不用的目录'
$keepLocales = @('zh-CN.pak', 'zh-TW.pak', 'en-US.pak', 'en-GB.pak')
Get-ChildItem (Join-Path $out 'locales') -File -ErrorAction SilentlyContinue |
  Where-Object { $keepLocales -notcontains $_.Name } |
  Remove-Item -Force -ErrorAction SilentlyContinue
$pdfjsDirs = @(
  (Join-Path $app 'node_modules\pdfjs-dist'),
  (Join-Path $app 'node_modules\pdf-to-img\node_modules\pdfjs-dist')
)
foreach ($pd in $pdfjsDirs) {
  if (-not (Test-Path $pd)) { continue }
  foreach ($sub in @('web', 'types', 'image_decoders')) {
    $d = Join-Path $pd $sub
    if (Test-Path $d) { Remove-Item $d -Recurse -Force -ErrorAction SilentlyContinue }
  }
}

Write-Host '[4/4] 完成'
$size = [math]::Round(((Get-ChildItem $out -Recurse -File | Measure-Object Length -Sum).Sum / 1MB), 1)
Write-Host ("[done] " + (Join-Path $out 'DocTree.exe') + "  ($size MB)")
