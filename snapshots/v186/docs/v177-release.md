# v177 发布记录（1.0.67）

> 合并分支 `v177` → `master`；安装版已更新；便携包已重打。
> 主线原版本：v171 / 1.0.61（tag `pre-v177`）

## 内容

- **Fischer 投影**：`fischer` 围栏块，自绘 SVG；横竖等长、左侧基团反序（NH₂→H₂N）、键贴住成键原子、自动上下标（NH₂/CH₃/SO₄²⁻/CuSO₄·5H₂O）
- **app.js 模块拆分**：`modules/state|ui|search|tree`，app.js 3155→2570 行
- **分组操作**：⋯ 菜单——重命名 / 合并到… / 解散组（合并会并组树+文档）
- **CI**：`.github/workflows/test.yml`（windows-latest，API+UI）
- **脚本归档**：658 个历史脚本 → `scripts/_archive/`（gitignore，本地保留）
- 保留主线 v171 的杂原子 0.85× 字号改动（chem.js 三方合并）

## 验证

| 项 | 结果 |
|---|---|
| API | 96/96 |
| UI | 135/135 |
| Electron（安装版） | 16/16 |
| 安装版 | 1.0.67，docs 38 / trees 24 / files 37 / groups 7（与备份一致） |
| 安装版 Fischer | 渲染成功（H₂N + 下标 tspan） |
| 安装版分组菜单 | 7 个分组都有 ⋯ |
| 便携包 | `release\DocTree-win32-x64`，1.0.67，525 MB；包内 server `/api/state`=1.0.67、首页 200 |

## 回滚通道

### 1. 用户数据（最重要）

部署前后**没有动** `%APPDATA%\文档树`。备份在：

```
%APPDATA%\文档树.bak-20261130-1425\
  docs\  trees\  files\  groups.json  flags.json  config.json  window.json  Local Storage\
```

恢复：关掉应用 → 把上述内容覆盖回 `%APPDATA%\文档树\`。
（Electron 的 Cache/GPUCache 没必要备份。）

### 2. 安装版运行时

完整旧版（1.0.61）目录备份：

```
%LOCALAPPDATA%\Programs\DocTree.bak-v171-20261130-1425\   (405.7 MB)
```

恢复：关应用 → 把 `DocTree.bak-v171-20261130-1425` 改名回 `DocTree`（先挪走当前目录）。

### 3. 源码

```
git tag pre-v177          # 04e8757，合并前的主线
git tag v177              # 合并后的 1.0.67
```

- 撤销合并：`git revert -m 1 <merge-commit>`（合并提交 `03e900f`）
- 或硬回退（会丢合并后的提交，分支 v177 仍保留）：`git reset --hard pre-v177`

### 4. 便携包

`release\DocTree-win32-x64` 已被 1.0.67 覆盖（旧 1.0.61 包没有单独备份）。
需要旧包时：`git switch pre-v177` → `npm run dist` 重打。

## 部署方式（可复现）

只替换应用代码，保留依赖与数据：

```powershell
$src = '<repo>'
$ra  = "$env:LOCALAPPDATA\Programs\DocTree\resources\app"
Remove-Item "$ra\lib","$ra\public","$ra\desktop" -Recurse -Force
Copy-Item "$src\lib" "$ra\lib" -Recurse
Copy-Item "$src\public" "$ra\public" -Recurse
Copy-Item "$src\desktop" "$ra\desktop" -Recurse
Copy-Item "$src\server.mjs" "$ra\server.mjs" -Force
Copy-Item "$src\package.json" "$ra\package.json" -Force
```

`node_modules`、`data`、`package-lock.json` 保持不动。
