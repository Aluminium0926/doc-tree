# v187 · 反应式被写进 ```smiles 块

> 版本 **UI v187 / APP 1.0.77**；测试 API 113/113、UI **152/152**。

## 现象

模型把反应式写成了 ```smiles 块（内容是 `reaction: …>>…` + label + reagents），
页面里就原样显示成一个带「复制/下载」的代码块，没有画结构。

## 原因

`parseBlock` 对 smiles 块只认 `smiles:` 行和正文，**忽略了 `reaction:` 行** →
解析出的 source 为空 → `enhanceChemBlocks` 按「空化学块」跳过（保留代码块）。

## 修法

1. smiles 块的 source 也接受 `reaction:` 行：`meta.smiles || meta.reaction || body`。
2. 解析出的 source 里出现 `>` 时，按 **reaction** 画（`enhanceChemBlocks` 归一化 kind）。
3. `draw()` 兜底：kind=smiles 但 source 含 `>` → 递归按 reaction 画。

## 验证

用截图里的那条油酸加氢：

```
reaction: OC(=O)CCCCCCCC/C=C\CCCCCCCCCC>>OC(=O)CCCCCCCCCCCCCCCCCCC
label: 油酸加氢生成硬脂酸
reagents: H2, Ni
```

渲染结果：`kind=reaction`、箭头 + `H2, Ni`、标题「油酸加氢生成硬脂酸」，
原代码块被替换。UI 测试新增 4 条（反应式识别、箭头、代码块替换、试剂显示）。

![效果](chem-smiles-rxn-v187.png)
