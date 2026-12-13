# v172/v173 · Fischer 投影渲染（阶段 1 已落地）

> 版本：**UI v173 / APP 1.0.63**（v172 首版；v173 修正横竖键等长）
> 方案见 `docs/v172-fischer-plan.md`；本次先落地「显式 rows」的最小可用版，并做好楔形兼容与回退。

## 一、用法

````
```fischer
label: D-glucose
smiles: OC[C@@H](O)[C@@H](O)[C@H](O)[C@H](O)C=O
top: CH2OH
bottom: CHO
H | OH
HO | H
H | OH
H | OH
```
````

- `smiles` 可选但**建议给**：复制按钮、缺 rows 时回退楔形都靠它
- `top` / `bottom` 是链端基团；`wedges: on` 把横向键画成小楔形
- 每行 `左 | 右` = 一个手性碳的横向取代基；竖直链自动连起来
- `smiles` 块也能用 `style: fischer`（但没 rows 会回退）

## 二、实现要点

- **自绘 SVG**，不依赖 RDKit 布局（RDKit 没有 Fischer，且会 `normalize_depiction` 重排方向）
- 几何：竖链一条线 + 每行两条横键 + 两端基团文字；**横竖键等长**（统一 58px 网格，v173 修正）
- 墨色固定 `#263140`：`.chem-figure` 卡片是白底，跟着主题继承会变成浅色看不见（首轮实测就踩了）
- 复用现有卡片外壳：标题、复制 SMILES、`data-state` 状态机、15s 看门狗
- **回退链**：`fischer 缺 rows → 用 smiles 画楔形并提示「投影数据不完整，已改用楔形式显示」→ 无 smiles 才报错`
- `data-style` 区分 `fischer` / `wedge`，方便排查

## 三、提示词

`lib/context.mjs` 增加规则：糖/氨基酸用 `fischer`（必须给 smiles，rows 至少一行）；3D 构型用 `smiles + @/@@`；
同一分子不要同时画两种。没写 rows 的 fischer 会自动退回楔形。

## 四、测试

`test-ui` §4.7 新增 9 条（总计 **116/116**）：

- Fischer 渲染成功、`style=fischer`、自绘 SVG
- 一条竖链 + 8 条横键（4 行 × 2）
- 上下端基团 `CH2OH / CHO`、四行左右基团齐全
- 墨色是深色（白卡片可读）
- 复制 SMILES 按钮仍在
- 缺 rows：回退楔形、不报错、有提示语

`npm test` → API 91/91、UI 116/116。

![Fischer 效果](chem-fischer-v172.png)

## 五、还没做（阶段 2）

- **只给 SMILES 自动推导 rows**（主链识别 + 用楔形标记/有符号体积做奇偶校验，方案已写）
- 取代基标签自动生成（CH2OH/COOH 等，>4 重原子回退）
- 环状糖的 Haworth 式

## 六、v173 修正：横竖键等长

首版竖键 62px、横键 52px，视觉上「横短竖长」。现在统一成 58px 网格：
相邻碳距、首尾到端基的竖段、横向取代基键长都等于 58px。
测试新增「横键长度 == 竖线总长 ÷ (行数+1)」的断言（±1px）。

## 七、v174 修正：键要连到"成键的那个原子"

1. **左侧基团反序**：左侧写 `NH2` 会变成 `H2N`（连接原子 N 贴着键），`OH→HO`、`CH3→H3C`、
   `CH2OH→HOCH2`、`COOH→HOOC`、`CHO→OHC`、`NO2→O2N` 等；表里没有的用「元素+氢数」规则兜底。
   右侧保持正常写法（`—NH2`、`—OH`）。
2. **键端贴住文字**：文字锚点从 `±(half+8)` 改成 `±half`，横键终点正好落在基团文字边缘（间隙 ≤2px）。
3. **端基对准竖线**：`CH2OH/COOH/CHO/CH3` 这类连接原子在首字母的，文字左对齐到竖线；
   `HO/H2N/HOOC` 这类反序写法右对齐到竖线。
4. 测试新增 3 条：左侧 `H2N`、右侧正常、键端间隙 ≤2px；另有端基对齐 ≤10px 的断言。

## 八、v175：自动上下标

输入里只能打平文本（`NH2`、`CH3`、`SO4^2-`），渲染时自动排版：

| 输入 | 输出 |
|---|---|
| `NH2` / `H2N` | NH₂ / H₂N |
| `CH3` / `CH2OH` | CH₃ / CH₂OH |
| `SO4^2-` 或 `SO4²⁻` | SO₄²⁻ |
| `NH3+` | NH₃⁺ |
| `CuSO4·5H2O` | CuSO₄·5H₂O（`·5` 是结晶水系数，不当下标） |
| `[Fe(CN)6]3-` | [Fe(CN)₆]³⁻（方括号后的数字按电荷） |

实现：`chemFormulaMarkup()` 把文字切成「普通 / 下标 / 上标」三种 run，
用 `<tspan dy="±…">` 排版（下标 9.5px、+3.2；上标 9.5px、−4.2），
`^` 标记的后续数字按上标处理。所有 Fischer 标签（左右基团、上下端基）都走它。