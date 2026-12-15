# DocTree v1.4.0（UI v195）

> 新功能：回答里可以直接画函数图（显函数 + 隐函数），离线、可缩放。

## 下载

| 平台 | 文件 |
|---|---|
| Windows | `DocTree-v1.4.0-win32-x64.zip` |
| Android | `DocTree-v1.4.0-android.apk`（versionCode 10400） |
| 浏览器 / PWA | `DocTree-v1.4.0-web.zip` |
| macOS（Apple Silicon） | `DocTree-darwin-arm64.zip` / `.dmg` |
| macOS（Intel） | `DocTree-darwin-x64.zip` / `.dmg` |

macOS 包由 GitHub Actions 构建，未签名：首次打开右键 → 打开，或
`xattr -dr com.apple.quarantine /Applications/DocTree.app`。

## 新增

### ```plot 函数图

模型回答里写 ```plot JSON 块，前端渲染成可拖动/缩放的图：

```plot
{
  "x": [-6, 6],
  "y": [-2, 4],
  "title": "y = sin x 与 y = x²/4",
  "curves": [
    { "fn": "sin(x)", "label": "y = sin x" },
    { "fn": "x^2 / 4", "label": "y = x²/4" }
  ]
}
```

- **显函数** `fn`、**隐函数** `eq`（如 `x^2+y^2=4`）、**点集** `points`；
- 一张图最多 6 条曲线，可带 `title` / `xlabel` / `ylabel` / `height`；
- JSXGraph 1.14.3（MIT）**vendor 内置**，首次出现 plot 块才加载，离线可用；
- 图例 + 工具栏：重置视图 / 复制代码 / 下载 SVG；
- 表达式白名单校验（sin/cos/exp/log/sqrt…），不 eval 模型文本；非法配置显示原因并保留源码。

## 测试

API **133/133**、UI **162/162**，新增 8 条 plot 断言（渲染、隐函数、颜色、图例、非法降级、懒加载一次、释放 board）。
