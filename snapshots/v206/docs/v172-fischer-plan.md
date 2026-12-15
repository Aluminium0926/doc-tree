# v172 方案 · 楔形式与 Fischer 投影兼容

> 目标：同一个化学块体系里，**既能画 3D 楔形/虚楔形（perspective），也能画 Fischer 投影**，
> 两者互不打架，且 LLM 写错时能优雅降级。
> 现状：`public/chem.js` 只走 RDKit 的 2D 描绘（支持 `@/@@` 自动楔形），没有 Fischer。

---

## 一、先明确两者的语义差别

| 表示法 | 表达什么 | 谁生成 | 视觉规则 |
|---|---|---|---|
| **楔形式**（wedge/hash） | 一个分子的 3D 构型（透视） | RDKit 从 SMILES 自动画 | 实楔=朝前，虚楔=朝后，链的方向自由 |
| **Fischer 投影** | 特定**平面投影约定**：主链竖直、横向键朝前 | 手写/模板（RDKit 没有 Fischer 布局） | 竖键朝后、横键朝前，C1 通常在上 |

关键：**Fischer 不是"画法风格"，而是一套构型约定**。所以不能只把楔形图旋转 90° 就冒充 Fischer，
必须按 Fischer 的几何重建。

---

## 二、总体设计：两套渲染器 + 一个块语法

```
chem.js
├── drawWedge(fig, info)     ← 现有流程（moleculeSvg + 方向吸附 + 裁剪）
├── drawFischer(fig, info)   ← 新增：自绘 SVG（竖链 + 横键 + 取代基标签）
└── draw()                   ← 按 info.style 分派；失败自动回退到另一套
```

- **默认 `style: wedge`**：老块完全不受影响（无 `style` 字段 = wedge）。
- **`style: fischer`** 或独立 ` ```fischer ` 块 → 走 Fischer。
- 回退链：`fischer 失败 → wedge（用同一 SMILES）→ 保留代码块`。**绝不出现"结构解析失败"**。

---

## 三、块语法（向后兼容）

### 3.1 显式 Fischer（MVP，最可靠）

````
```fischer
label: D-glucose
smiles: OC[C@@H](O)[C@@H](O)[C@H](O)[C@H](O)C=O
chain: 1-2-3-4-5-6          # 主链原子序号（从 SMILES 解析后的 1-based 索引，可省略）
top: CH2OH                  # 顶端基团（可省略，C1 在顶端为默认）
rows:                       # 每个手性碳一行：左 | 右（可省略，省略则从 SMILES 推导）
  H | OH
  HO | H
  H | OH
  H | OH
```
````

字段：
| 字段 | 必填 | 说明 |
|---|---|---|
| `smiles` | 是 | 复制按钮、回退、校验都用它 |
| `chain` | 否 | 主链原子序号；省略时自动取最长碳链 |
| `top` / `bottom` | 否 | 链端基团，决定上下方向 |
| `rows` | 否 | `左 | 右` 逐行；省略则自动推导（见 §4） |
| `wedges` | 否 | `on` 时横向键加小楔形（默认 `off`，按 IUPAC 惯例用实线） |

### 3.2 一个块两种画法（兼容/对照）

````
```smiles
label: (R)-2-butanol
C[C@@H](O)CC
style: wedge          # 或 fischer
```
````

同一个 SMILES 想切成 Fischer 时，`style: fischer` 触发布局，失败自动回退 wedge。
**提示词里要求：同一分子只画一种，不要并排两种**（课堂对照可以显式写两个块）。

---

## 四、Fischer 布局算法（自绘 SVG）

### 4.1 取数据

RDKit minimal 实测可用（`public/vendor/rdkit`）：

- `mol.get_molblock()` → 原子（元素/坐标）、键（两端/级数/**楔形标记** 1=up, 6=down）
- `mol.get_stereo_tags()` → `{"CIP_atoms":[[idx,"(R)"],...]}`（实测：D-葡萄糖 4 个手性碳都能拿到 R/S）
- `mol.get_smiles()` / `get_v2Kmolblock()` 备用

> 注意：`get_coords()` 对新 mol 返回 `[]`，坐标要读 molblock；`set_new_coords()` 存在但
> **未验证 RDKit 画图是否尊重它**（它有 `normalize_depiction`/`straighten_depiction`，很可能会重排）。
> 因此 Fischer **自绘 SVG**，不赌 RDKit 的坐标。

### 4.2 主链与方向

1. 若给了 `chain`：直接用。
2. 否则取**最长碳链**（BFS over C 原子，允许链上杂原子时用 `chain` 显式指定）。
3. 方向：默认链首（C1）在顶端；`top:` 若等于链尾基团则翻转。
4. 链端基团（CHO/CH2OH/COOH/CH3…）画在顶端/底端文字。

### 4.3 每个手性碳的左右分配（核心，用"奇偶校验"而不是 CIP 排序）

不想手写 CIP 优先级规则（易错），用**几何奇偶性**判断两种左右分配哪个和 SMILES 一致：

```
原始分子（来自 molblock）：
  中心原子的 4 个邻居按固定顺序 [a,b,c,d]
  每个邻居的 z：楔形 up → +1；down → -1；否则 0
  V_orig = sign( det[b-a, c-a, d-a] )      // 有符号体积

Fischer 候选（左/右分配 A 或 B）：
  上=(0,+1,-1)  下=(0,-1,-1)  右=(+1,0,+1)  左=(-1,0,+1)   // 竖=朝后，横=朝前
  按同样的邻居顺序算 V_fischer

选 V_fischer 与 V_orig 同号的那个分配。
```

好处：
- 不需要实现 CIP 排序（RDKit 只给 R/S 标签，不给每个配体的优先级）；
- 天然处理"H 在横线上"的情况；
- 可**交叉校验**：布局完成后再用 `get_stereo_tags()` 的 R/S 检查一次，不一致就交换左右并重画（兜底）。

### 4.4 画法与尺寸

```
        CH2OH            ← 链端基团（文字）
          │
    H ─── C ─── OH       ← 每行：左基团 ─ C ─ 右基团
          │
   HO ─── C ─── H
          │
          ...
          │
         CHO
```

- 链间距 `dy = 64px`；横键长 `46px`；基团文字 13px（`font-family` 跟随全局）
- 键：竖直/水平都用 `stroke-width:1.6` 实线；`wedges: on` 时横键画成小实楔形
- 立体中心不做任何旋转吸附（Fischer 的方向是语义的一部分，**不能套用 wedge 的吸附算法**）
- 尺寸：`scale = min(可用宽 / 图宽, 420 / 图高, 1.5)`，与现有 `fitMolecule` 一致
- 卡片外壳复用现成的 `.chem-figure`（标题、复制 SMILES、data-state 状态机、15s 看门狗）

### 4.5 取代基标签

- 单原子/单基团：`H / OH / O / NH2 / CH3 / F / Cl / Br / I / SH / NO2`
- 两三个重原子：按价键拼 `CH2OH / CHO / COOH / CONH2`（用 molblock 的键级 + 元素，重原子 ≤4）
- 更大的取代基：显示 `R` 会误导 → 该行**不画 Fischer**，整体回退 wedge（并 `toast` 一句"取代基太大，已用楔形式显示"）

---

## 五、提示词协议（`lib/context.mjs`）

```
- 需要表达立体构型时：
  - 默认用 smiles（楔形式）：SMILES 里用 @/@@ 标明手性，RDKit 会自动画实/虚楔形。
  - 只有糖、氨基酸这类需要 Fischer 投影时才用 fischer 块：
    fischer 块必须给 smiles（用于复制/回退），可给 chain/top/rows。
  - 同一分子不要同时画楔形式和 Fischer；要对照请写成两个块并分别说明。
  - 不确定构型时不要写 @/@@，也不要写 fischer（宁可用平面结构）。
```

---

## 六、测试

| 用例 | 断言 |
|---|---|
| D-葡萄糖 Fischer | 竖链 6 个碳；C2/C3/C5 的 OH 在右、C4 在左（按 rows 或推导）；顶端 CH2OH |
| L-丙氨酸 Fischer | 3 行：CH3 在上、COOH 在下、H 左 / NH2 右 |
| 2-丁醇 `style: fischer`（无 rows） | 自动推导成功，且与 `get_stereo_tags()` 的 (S) 一致 |
| 同一分子 wedge 默认 | 仍是现有楔形图（回归：`docs/chem-*` 快照不变） |
| Fischer 数据非法 | 回退 wedge；无 `smiles` 时保留代码块；不出现"结构解析失败" |
| 几何断言 | 所有竖键 |Δx| < 1px；横键 |Δy| < 1px；行距一致；不超卡片宽 |
| 视觉回归 | `docs/chem-fischer-v172.png`（葡萄糖 + 丙氨酸） |

现有 107 条 UI 测试全部保持绿色；新增约 8 条。

---

## 七、分阶段（预计）

| 阶段 | 内容 | 产出 | 量 |
|---|---|---|---|
| 0 | Spike：`set_new_coords` 是否被 RDKit 画图尊重 | 结论写进本文；决定是否需要自绘（默认按自绘做） | 0.5h |
| 1 | 语法 + 解析（`fischer` 块、`style:` 字段）+ 显式 `rows` 渲染 | 能把手写的 Fischer 画出来 | 3h |
| 2 | 自动推导：主链识别 + 奇偶校验左右分配 + 取代基标签 | 只给 SMILES 也能画 Fischer | 4h |
| 3 | 提示词协议 + 回退 + 测试 + 视觉回归 | 交付 v172 | 3h |

---

## 八、明确不做（本期）

- 环状糖的 Haworth 式（另一个专门的画法，另开方案）
- 大取代基（>4 重原子）的自动画法 → 回退楔形
- 立体化学错误自动纠正（只做"左右分配与 SMILES 一致"的校验）
