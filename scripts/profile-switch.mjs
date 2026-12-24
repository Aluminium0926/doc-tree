import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import puppeteer from 'puppeteer-core'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
// Linux PSS benchmark. Run CHROME=/path/to/chrome node scripts/profile-switch.mjs
// The generator runs outside the measured server to exclude PDF authoring and import memory.
const fixture = process.env.FIXTURE || fs.mkdtempSync(path.join(os.tmpdir(),'dt-bench-'))
if (!process.env.FIXTURE) {
  const gen = spawnSync(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), 'make-switch-fixture.mjs'),fixture], {stdio:'inherit'})
  assert.equal(gen.status,0)
}

process.env.DOCTREE_DATA=fs.mkdtempSync(path.join(os.tmpdir(),'doc-switch-'))
process.env.PORT='4447'
process.env.HOST='127.0.0.1'
await import('../server.mjs')
const b=await puppeteer.launch({executablePath:process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',args:['--disable-gpu']})
const page=await b.newPage()
const errors=[]; page.on('pageerror',e=>errors.push(e.message))
const base='http://127.0.0.1:4447'

const ids=[]
const data=process.env.DOCTREE_DATA
// Run with a copy of the synthetic three-PDF bench-switch dataset on Linux.
fs.cpSync(fixture,data,{recursive:true})
if(!process.env.FIXTURE) fs.rmSync(fixture,{recursive:true,force:true})
for(const f of fs.readdirSync(data+'/docs')) ids.push(f.split('.')[0])
const cdp=await b.target().createCDPSession()
async function memory(){
 const {processInfo}=await cdp.send('SystemInfo.getProcessInfo')
 let total=0,renderer=0
 for(const {id,type} of [...processInfo,{id:process.pid,type:'server'}]){
  try{
   const kb=+fs.readFileSync('/proc/'+id+'/smaps_rollup','utf8').match(/^Pss:\s+(\d+)/m)[1]
   total+=kb
   if(type==='renderer') renderer+=kb
  }catch{}
 }
 if(process.platform!=='linux'||!renderer) throw new Error('Memory test requires Linux /proc/smaps_rollup')
 return [total,renderer]
}
await page.setViewport({width:1440,height:900})
await page.goto(base)
await page.waitForSelector('.doc-item')
await new Promise(r=>setTimeout(r,500));console.log('idle',await memory());const mem=[];const result=[]
for(let i=0;i<21;i++){
 const ms=await page.evaluate(id=>new Promise((ok,fail)=>{
 const item=document.querySelector('.doc-item[data-id="'+id+'"]')
 const start=performance.now()
 const timer=setTimeout(()=>fail(Error('no render '+document.querySelector('#pages')?.innerHTML.slice(0,220)+' '+document.body.innerText.slice(-100))),6000)
 const check=()=>{
 const el=document.querySelector('#pages .page')
 if(el?.dataset.docId!==id||el.dataset.drawn!=='1'||!el.querySelector('.textLayer span')||getComputedStyle(el).visibility!=='visible')return
 observer.disconnect();clearTimeout(timer)
 const ready=performance.now()-start
 requestAnimationFrame(()=>ok([Math.round(ready),Math.round(performance.now()-start)]))
 }
 const observer=new MutationObserver(check);observer.observe(document.body,{childList:true,subtree:true,attributes:true})
 item.click()
 }),ids[i%3])
 result.push(ms)
 await new Promise(r=>setTimeout(r,250));mem.push(await memory())
}
console.log(JSON.stringify(result));console.log(JSON.stringify(mem))
function median(values) {
  const a=values.slice().sort((x,y)=>x-y)
  const mid=Math.floor(a.length/2)
  return (a[mid]+a[a.length-1-mid])/2
}
console.log({coldMs:median(result.slice(0,3).map(x=>x[0])),warmMs:median(result.slice(3).map(x=>x[0])),
  warmFrameMs:median(result.slice(3).map(x=>x[1])),finalPssKiB:mem.at(-1)[0]})
const click = id => page.evaluate(id=>document.querySelector('.doc-item[data-id="'+id+'"]').click(),id)
const shown = id => page.waitForFunction(id=>document.querySelector('#pages .page')?.dataset.docId===id && !document.querySelector('#page-scroll.is-switching'),{},id)
await page.evaluate(()=>document.querySelector('#pages .page[data-page="60"]').scrollIntoView({block:'start'}))
await page.waitForSelector('#pages .page[data-page="60"][data-drawn="1"]')
const top = await page.$eval('#page-scroll',el=>el.scrollTop)
await click(ids[0])
await shown(ids[0])
await click(ids[2])
await shown(ids[2])
assert.ok(Math.abs(await page.$eval('#page-scroll',el=>el.scrollTop)-top)<3)
await page.evaluate(ids=>{ for(const id of ids) document.querySelector('.doc-item[data-id="'+id+'"]').click() }, [ids[0],ids[2],ids[1]])
await shown(ids[1])
await new Promise(r=>setTimeout(r,500))
assert.equal(await page.$eval('#pages .page',p=>p.dataset.docId),ids[1])
assert.ok(await page.$eval('#pages .textLayer',l=>l.textContent.includes('lecture')))
console.log('PASS: scroll restoration, rapid switching, text layer')
const store = await import('../lib/store.mjs')
const target = ids[0]
await store.updateDoc(target,d=>{
 d.title='Changed title'
 d.highlights=[{id:'test',page:1,color:'#ffee11',rects:[{x:.1,y:.1,w:.1,h:.1}]}]
 return d
})
await store.saveTree(target,{nodes:{node1:{id:'node1',docId:target,question:'Changed question',answer:'answer',anchor:{page:1},createdAt:Date.now()}}})
await click(target)
await shown(target)
await page.waitForFunction(()=>document.querySelector('#doc-title').textContent==='Changed title' && document.querySelector('#node-count').textContent.includes('1') && document.querySelector('.hl'))
await click(ids[1]);await shown(ids[1])
await store.saveTree(target,{nodes:{}})
await click(target);await shown(target)
await page.waitForFunction(()=>!document.querySelector('#node-count').textContent)
console.log('PASS: metadata, highlight, tree refreshed')
for(const n of [3,5,7,9,11,13,15,17,19,21,23,25,27,29,31,33,35,37,39,41,1]){
 await page.evaluate(n=>document.querySelector('#pages .page[data-page="'+n+'"]').scrollIntoView({block:'start'}),n)
 await page.waitForFunction(n=>{
   const el=document.querySelector('#pages .page[data-page="'+n+'"]')
   return el.dataset.drawn==='1' && el.querySelector('canvas')?.width>0 && el.querySelector('.textLayer span')
 },{timeout:5000},n)
}
await new Promise(r=>setTimeout(r,1200))
console.log('scroll',await memory())
assert.deepEqual(errors,[])
console.log('PASS: 21 page jumps with rendered text')
await b.close()
fs.rmSync(data,{recursive:true,force:true})
process.exit()
