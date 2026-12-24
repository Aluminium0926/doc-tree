import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'
process.env.DOCTREE_DATA=fs.mkdtempSync(path.join(os.tmpdir(),'doc-switch-'))
process.env.PORT='4447'
process.env.HOST='127.0.0.1'
await import('../server.mjs')
const b=await puppeteer.launch({executablePath:process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--disable-gpu']})
const page=await b.newPage()
const errors=[];page.on('pageerror',e=>errors.push(e.message))
const base='http://127.0.0.1:4447'
import {PDFDocument} from 'pdf-lib'
const ids=[]
for(const name of ['Alpha','Beta','Gamma']){
 const doc=await PDFDocument.create()
 for(let i=0;i<8;i++){
 const p=doc.addPage([595,842])
 for(let k=0;k<34;k++)p.drawText(name+' lecture page '+(i+1)+' question '+k+'  differential equations and integrals',{size:13,x:25,y:810-k*23})
 }
 const r=await fetch(base+'/api/import',{method:'POST',headers:{'x-filename':name+'.pdf','x-doctree-client':'test-suite'},body:await doc.save()})
 ids.push((await r.json()).doc.id)
}
const store=await import('../lib/store.mjs')
for (const id of ids) {
 const nodes={}
 for(let i=0;i<Number(process.env.COUNT||150);i++){
  const key='q'+i
  nodes[key]={id:key,docId:id,createdAt:i,question:'Review '+i,answer:(process.env.VARY ? 'Question '+i+' for '+id+'\n\n' : '')+('### Taylor expansion\n\nWe use $f(x)$ at $x=0$ with $h\\to 0$ and $x^2+y^2=1$.\n\n$$\\lim_{h\\to0}\\frac{f(x+h)-f(x)}{h}=f\'(x)$$\n\n').repeat(2),anchor:{page:1},status:'done'}
 }
 await store.saveTree(id,{nodes})
}
await page.setViewport({width:1440,height:900})
await page.goto(base)
await page.waitForSelector('.doc-item')
const result=[]
for(let i=0;i<15;i++){
 const ms=await page.evaluate(id=>new Promise((ok,fail)=>{
 const item=document.querySelector('.doc-item[data-id="'+id+'"]')
 const start=performance.now()
 const timer=setTimeout(()=>fail(Error('no render')),30000)
 const check=()=>{
 const el=document.querySelector('#pages .page')
 if(el?.dataset.docId!==id||el.dataset.drawn!=='1'||!el.querySelector('.textLayer span')||getComputedStyle(el).visibility!=='visible')return
 const tree=document.querySelector('#tree')
 const viewport=tree.getBoundingClientRect()
 let visible=0
 for(const card of tree.querySelectorAll('.node-card')){
   const r=card.getBoundingClientRect()
   if(r.top>=viewport.bottom)break
   if(r.bottom<=viewport.top)continue
   visible++
   if(card.querySelectorAll('.katex').length!==10)return
 }
 if(!visible)return
 observer.disconnect();clearTimeout(timer)
 const ready=performance.now()-start
 requestAnimationFrame(()=>requestAnimationFrame(()=>ok([Math.round(ready),Math.round(performance.now()-start),document.querySelectorAll('#tree .katex').length])))
 }
 const observer=new MutationObserver(check);observer.observe(document.body,{childList:true,subtree:true,attributes:true})
 item.click()
 }),ids[i%3])
 console.log(ms);result.push(ms)
 await new Promise(r=>setTimeout(r,250))
}
console.log(JSON.stringify(result))
for (const [label, rows] of [['first', result.slice(0,3)],['return',result.slice(3)]]) {
 const median=i=>{const a=rows.map(r=>r[i]).sort((a,b)=>a-b);return (a[Math.floor(a.length/2)]+a[Math.floor((a.length-1)/2)])/2}
 console.log(label, {visibleMs:median(0),twoFramesMs:median(1)})
}
const target = '#tree .node[data-id="q90"]'
await page.$eval(target, el => el.scrollIntoView({block:'start'}))
await page.waitForSelector(target+' .katex',{timeout:5000})
await new Promise(r=>setTimeout(r,500))
await page.$eval(target, el => el.scrollIntoView({block:'start'}))
const pos=()=>page.$eval(target,el=>el.getBoundingClientRect().top)
const before=await pos()
for(const id of [ids[0],ids[2]]) {
 await page.evaluate(id=>document.querySelector('.doc-item[data-id="'+id+'"]').click(),id)
 await page.waitForFunction(id=>document.querySelector('#pages .page')?.dataset.docId===id && !document.querySelector('#page-scroll.is-switching'),{},id)
}
await page.waitForSelector(target+' .katex',{timeout:5000})
await new Promise(r=>setTimeout(r,500))
console.log('q90 position', before,await pos())
if (process.env.DIAG) {
const dialog=new Promise(resolve=>page.once('dialog',async d=>{console.log(d.message().slice(0,120));await d.accept();resolve()}))
await page.keyboard.down('Alt');await page.keyboard.down('Shift');await page.keyboard.press('KeyD');await dialog
}
assert.ok(Math.abs(before-await pos())<20)
// A changed answer must replace the parked one, even if the PDF is unchanged.
const open = async id => {
  await page.evaluate(id=>document.querySelector('.doc-item[data-id="'+id+'"]').click(),id)
  await page.waitForFunction(id=>document.querySelector('#pages .page')?.dataset.docId===id &&
    !document.querySelector('#page-scroll.is-switching'),{},id)
}
await open(ids[1])
const latest=await store.getTree(ids[2])
latest.nodes.q90.answer='Updated formula $x^4$'
await store.saveTree(ids[2],latest)
await open(ids[2])
await page.waitForFunction(sel=>{
 const a=document.querySelector(sel+' .answer')
 return a?.textContent.includes('Updated formula') && a.querySelector('.katex')
},{timeout:5000},target)
assert.equal(await page.$$eval('#tree',els=>els.length),1)
assert.ok(await page.$$eval('.tree-surface:not(#tree)',els=>els.length<=3 && els.every(e=>e.inert)))
await page.evaluate(ids=>ids.forEach(id=>document.querySelector('.doc-item[data-id="'+id+'"]').click()),[ids[0],ids[2],ids[1]])
await page.waitForFunction(id=>document.querySelector('#pages .page')?.dataset.docId===id,{},ids[1])
await new Promise(r=>setTimeout(r,400))
assert.equal(await page.$eval('#pages .page',e=>e.dataset.docId),ids[1])
assert.equal(await page.$eval('#tree',e=>e.textContent.includes('Updated formula')),false)
assert.deepEqual(errors,[])
console.log('PASS: scroll anchor, answer invalidation, inactive trees, rapid switches')
await b.close();fs.rmSync(process.env.DOCTREE_DATA,{recursive:true,force:true});process.exit()
