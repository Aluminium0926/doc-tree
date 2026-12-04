# v181 · 短标题没生成：预算被推理吃光

> 版本 **UI v181 / APP 1.0.71**；测试 API **105/105**、UI **147/147**。

## 现象

v178 加了「模型总结短标题」，实测树视图里还是原问题，没有任何标题。

## 根因

标题请求走 `chat(messages, { maxTokens: 32 })`。当前模型是 `deepseek-flash`（推理模型），
**32 个 token 全花在 reasoning 上**，`content` 是空串：

```
finish_reason: "length"
completion_tokens: 32  (reasoning_tokens: 32)
content: ""            ← 所以 cleanShort('') 为空，short 没写进去
```

之前测试用的是假模型（不管多少 token 都回文本），所以没暴露。

## 修法

`lib/services/shorten.mjs`：

```js
let out = ''
for (const maxTokens of [400, 1200]) {      // 先 400，仍空再放宽到 1200
  out = await chat(messages, { maxTokens, temperature: 0 })
  if (cleanShort(out)) break
}
```

真实模型实测：

```
maxTokens=400  → "询问输出结果"  1.3s
maxTokens=1200 → "输出结果是什么" 1.6s
```

## 防回归

- API 新增 3 条 `cleanShort` 单测（去引号、去句末标点、截断 14 字）
- UI 新增断言：**标题请求的 `max_tokens` 必须 ≥ 200**（假模型会记录最后一次标题请求体）
