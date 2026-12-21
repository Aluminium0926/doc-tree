import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildAskMessages } from '../lib/context.mjs'
const doc = {id:'a',title:'主文',pages:[{no:1,text:'实验说明'}]}
const kb = {id:'b',title:'手册',pages:[{no:7,text:'青岚项目的校验码为 QX-872'}]}
function ask(question, anchor={}, knowledgeDocs=[kb], parent=null){
  const tree={nodes:parent?{p:parent}:{}}
  return buildAskMessages({doc,tree,node:{id:'n',question,anchor,parentId:parent?.id},knowledgeDocs})[1]
}
test('首次请求包含知识库唯一答案和来源',()=>{
 const m=ask('青岚项目的校验码是多少？')
 assert.match(m._volatileText,/《手册》.*第7页.*QX-872/)
 assert.ok(!m._stableText.includes('QX-872'))
})
test('划词',()=>assert.match(ask('解释一下',{quote:'青岚'}).content,/QX-872/))
test('追问',()=>assert.match(ask('为什么？',{},[kb],{id:'p',question:'青岚项目',anchor:{}}).content,/QX-872/))
test('无关问题、空查询、未关联、无文字层',()=>{
 for(const m of [ask('线粒体'),ask('？'),ask('青岚',{},[]),ask('青岚',{},[{...kb,pages:[]}])]) assert.ok(!m.content.includes('QX-872'))
})
test('限制片段数',()=>{
 const m=ask('青岚',{},[{...kb,pages:Array.from({length:10},(_,i)=>({no:i+1,text:'青岚 QX-872'}))}])
 assert.equal(m.content.split('QX-872').length-1,3)
})
