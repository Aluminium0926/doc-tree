# v186 · 「API 4.10.38 与 Worker 6.4.299 不匹配」

> 版本 **UI v186 / APP 1.0.76**；测试 API 113/113、UI 148/148。

## 报错意思

这是 **PDF.js**（文档树用来渲染/解析 PDF 的库）在说：
「主线程的 pdf.js 是 4.10.38，但 worker 是 6.4.299」。

pdf.js 把 worker 缓存在 `globalThis.pdfjsWorker` 上，是**整个 Node 进程共享**的。
服务端同时存在两份 pdf.js：

| 用途 | 依赖 | 版本 |
|---|---|---|
| 页面栅格化（问图/OCR/预览） | `pdf-to-img` | **6.4.299**（内置） |
| 导入时提取 PDF 文字 | 根依赖 `pdfjs-dist` | **4.10.38** |

先渲染过页面（6.4.299 的 worker 挂到全局），再导入 PPTX 时：
PPTX 先被 PowerPoint/LibreOffice 转成 PDF → 用 4.10.38 的 API 解析，
worker 却还是全局里 6.4.299 的 → 直接抛这个错，导入失败。
所以它跟 PPTX 本身无关，是**同进程两个 pdf.js 版本打架**。

## 修法

`lib/extract.mjs` 不再用根依赖，改成用 `pdf-to-img` 旁边那份 pdfjs（6.4.299）：
服务端两条路径统一到 6.4.299，worker 版本永远一致。
顺带适配 6.x 的两处变化：`cMapUrl`/`standardFontDataUrl` 必须是 `file://` URL（带结尾斜杠），
`destroy` 走 `task.destroy()` + `doc.destroy?.()`。

## 验证

```
1) pdf-to-img 渲染页面（拉起 6.4.299 worker）✓
2) 同一进程里 extract() 解析 PDF ✓（修复前这里抛版本不匹配）
3) 再解析第二个 PDF ✓
4) PPTX 导入 ✓
```

## 说明

根依赖 `pdfjs-dist@4.10.38` 还留着（其他依赖可能用），但服务端不再直接用它。
以后有网可以把它升到 6.x 彻底统一；当前离线环境做不到，所以用「指向 6.4.299」的方式解决。
