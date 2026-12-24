import { test } from 'node:test'
import assert from 'node:assert/strict'
import { wellFormed, safeSlice, splitChunks, execTool } from '../lib/context.mjs'

const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

test('孤立代理字符会被清理', () => {
  const s = wellFormed('前\uD83D后\uDE00')
  assert.equal(lone.test(s), false)
  assert.ok(s.includes('\uFFFD'))
})

test('safeSlice 不切开代理对', () => {
  const s = 'a𝑥b' // 𝑥 = U+1D465
  assert.equal(safeSlice(s, 0, 2), 'a')
  assert.equal(safeSlice(s, 2, 4), 'b')
  assert.equal(safeSlice(s, 0, 3), 'a𝑥')
  assert.equal(lone.test(safeSlice(s, 1, 3)), false)
})

test('splitChunks 在 700 字边界遇到数学符号不产生孤立代理字符', () => {
  const doc = { pages: [{ no: 1, text: 'a'.repeat(699) + '𝑥b' }] }
  const chunks = splitChunks(doc)
  assert.equal(chunks.length, 2)
  assert.equal(chunks.every((c) => !lone.test(c.text)), true)
  assert.equal(chunks[1].text, '𝑥b')
})

test('read_page 截断不产生孤立代理字符', () => {
  const doc = { id: 'd1', title: '数学页', pages: [{ no: 1, text: 'a'.repeat(4999) + '𝑥b' }] }
  const out = execTool([doc], 'd1', 'read_page', { page: 1 })
  assert.equal(lone.test(out), false)
  assert.ok(out.includes('第 1 页'))
})
