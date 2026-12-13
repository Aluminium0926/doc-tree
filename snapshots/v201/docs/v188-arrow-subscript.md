# v188 · 反应箭头上的化学式下标

> 版本 **UI v188 / APP 1.0.78**；测试 API 113/113、UI **153/153**。

## 现象

反应式箭头上方的试剂显示成 `O2`，不是 `O₂`。

## 原因

箭头上/下的试剂与条件走的是 **HTML**（`.chem-agents` / `.chem-cond-arrow`），
而自动上下标只做在 Fischer 的 **SVG** 文字里（`chemFormulaMarkup` 输出的是 `<tspan>`），
HTML 这边一直用 `esc()` 原样输出。

## 修法

新增 `chemFormulaHtml()`（HTML 版，输出 `<sub>` / `<sup>`，规则与 SVG 版一致：
数字下标、`+/-/^` 上标、`·5` 结晶水系数不当下标、`]` 后按电荷）。
应用到：

- 反应箭头上的试剂（`reagents`）
- 反应箭头下的条件（`conditions`）
- 图注里的 `conditions`

## 效果

| 输入 | 显示 |
|---|---|
| `O2` | O₂ |
| `O2, H2O` | O₂, H₂O |
| `H2, Ni` | H₂, Ni |
| `SO4^2-` | SO₄²⁻ |

![效果](chem-arrow-sub-v188.png)

## 测试

UI 新增断言：箭头上的 `H2` 必须渲染成 `H<sub>2</sub>`。
