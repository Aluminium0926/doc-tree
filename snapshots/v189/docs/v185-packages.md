# v185 / 1.0.75 安装包

| 产物 | 路径 | 大小 |
|---|---|---|
| Windows 便携版（文件夹） | `release/DocTree-win32-x64` | 533 MB |
| Windows 便携版（zip） | `release/DocTree-v1.0.75-win32-x64.zip` | 218 MB |
| Android APK | `release/DocTree-v1.0.75-android.apk` | 7.6 MB（versionCode 75 / 1.0.75） |
| 移动端 Web（PWA 资源） | `release/DocTree-v1.0.75-web.zip` | 7.6 MB |

校验值见 `release/SHA256SUMS.txt`；旧的 1.0.61 产物已移到 `release/old-v1.0.61/`。

## Windows 包的组装方式

`npm run dist`（electron-packager）这次在 **rcedit 写 exe 版本资源** 这一步失败：

```
rcedit-x64.exe …DocTree.exe --set-file-version 1.0.75
Fatal error: Unable to commit changes
```

对一份普通的 `electron.exe` 副本单独跑 rcedit 也失败 → 是本机环境限制了 PE 资源写入
（安全策略/杀软），不是项目问题。

所以改用 `scripts/pack-local.ps1`：本地 Electron 运行时 + `build/stage` 手工组装。
**代价**：`DocTree.exe` 右键属性里的产品名/版本还是 Electron；
应用内版本（关于/更新检查）来自 `public/modules/state.js`，显示 1.0.75，不受影响。

以后换一台能跑 rcedit 的机器，仍然建议 `npm run dist`（带图标与版本资源）。

## APK

`mobile/build-apk.ps1`（不依赖 Gradle，aapt2 + d8 + apksigner）：

- 版本号现在由 `scripts/bump-version.mjs` 自动写入 `mobile/android/AndroidManifest.xml`（versionCode=主版本号末段，versionName=x.y.z）
- 打包把 `mobile/www`（v185 / 1.0.75）塞进 assets
