# DocTree v1.4.8（UI v203）

> 修复追问树并发写入导致的**短标题丢失 / 已删节点复活 / 同组覆盖**问题（采纳外部补丁并补充一处持久化修复）。

## 下载

| 平台 | 文件 |
|---|---|
| Windows | `DocTree-v1.4.8-win32-x64.zip`（170.6 MB，exe 已写入版本资源 1.4.8.0 + 图标） |
| Android | `DocTree-v1.4.8-android.apk`（10408） |
| 浏览器 / PWA | `DocTree-v1.4.8-web.zip` |
| macOS（arm64 / x64） | `DocTree-darwin-*.zip` / `.dmg`（CI 构建） |

## 修复内容

1. **只合并回答字段**：提问/续写结束时，从磁盘重新读树，只覆盖 `answer / reasoning / sources / usage / status / stopped / error`，保留并发生成的 `short / shortV` 和其它节点；
2. **组内共享写入队列**：`updateTree` 的队列键改为树的**物理路径**（`trees/group-<gid>.json`），同组不同文档并发修改不会再互相覆盖；
3. **删节点进入队列**：`deleteNode` 改走 `updateTree`，流式回答期间删掉的节点不会在回答结束时被写回/复活；
4. **空正文兜底也落盘**：把「模型只输出了思考」的提示放在保存前写入（原来只进 done 事件，刷新后看不到），属于对补丁的补充；
5. 新增 `scripts/test-tree-write.mjs`（4 条，真实路由 + mock 上游 + 磁盘存储），接入 `npm test` 与 CI。

## 测试

| 项 | 结果 |
|---|---|
| 新增并发测试（修复前） | ❌ 0/4（已验证） |
| 新增并发测试（修复后） | ✅ 4/4 × 20 轮 = 80/80 |
| API 测试 | ✅ 138/138 |
| UI 测试 | ✅ 177/177 |

## 评估结论（为什么采纳）

- 四个问题经代码核对都是**真实存在**的：`runAsk` 结束时 `saveTree` 整树覆盖、`deleteNode` 无队列、`updateTree` 用 docId 作键（组内不同 doc 各排各的队）；
- 补丁实现与现有 `updateTree` 队列模型一致，改动面小（4 个文件 + 1 个测试），测试覆盖并发时序；
- 唯一保留意见：`mergeGroups` 仍直接写组树（低概率并发），后续可一并纳入队列；本版未动。
