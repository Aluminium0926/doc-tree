# DocTree v1.4.5（UI v200）

> 包体瘦身：Windows 解压后 **526 MB → 401 MB**，压缩包 **208.6 MB → 170.6 MB**（-18%）。
> 无功能变更。

## 下载

| 平台 | 文件 | 大小 |
|---|---|---|
| Windows | `DocTree-v1.4.5-win32-x64.zip` | 170.6 MB |
| Android | `DocTree-v1.4.5-android.apk`（10405） | 7.5 MB |
| 浏览器 / PWA | `DocTree-v1.4.5-web.zip` | 7.5 MB |
| macOS（arm64 / x64） | `DocTree-darwin-*.zip` / `.dmg` | CI 构建（同样做了瘦身） |

## 做了什么

1. **去掉生产包里用不到的依赖**
   - `pdfjs-dist`（73 MB）：运行时用的是 `pdf-to-img` 自带的 6.4.299，根目录这份只有开发期的
     `pptx-renderer` 用，移到 devDependencies；
   - `katex`（4.6 MB）：前端用的是 `public/vendor/katex`，node_modules 这份没人引用，移到 devDependencies。
2. **只保留常用 locale**：Electron 自带 55 个语言包（49 MB），只留 `zh-CN / zh-TW / en-US / en-GB`（2.3 MB）。
3. **删除 pdfjs 运行时不用的目录**：`web/`、`types/`、`image_decoders/`。
4. macOS 构建在 CI 里做同样的 locale 裁剪（只留 `en / zh_CN / zh_TW.lproj`）。

## 验证

- `npm test`：API 138/138、UI 172/172；
- 用**裁剪后的包**单独跑了一次真实 PDF 渲染（`renderPageImage`）：正常输出 PNG dataURL（492 KB），
  说明 `pdf-to-img` + pdfjs 6.4.299 + canvas 链路没被删坏。

## 还能再瘦（未做，需确认）

- `dxcompiler.dll`（25 MB）+ `vk_swiftshader.dll`（5.3 MB）：WebGPU/软件 GPU 用，DocTree 不用 3D；
  删掉大概率没事，但要实机跑一轮确认；
- Electron 主程序 `DocTree.exe` 238 MB、`resources.pak` 13 MB、`icudtl.dat` 11 MB 是运行时本体，动不了；
- 改用 asar 打包能减少文件数、加快启动，体积基本不变。
