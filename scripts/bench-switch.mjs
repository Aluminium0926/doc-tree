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
page.on('pageerror',e=>console.log(e.message))
const base='http://127.0.0.1:4447'
import {PDFDocument} from 'pdf-lib'
const ids=[]
for(const name of ['Alpha','Beta','Gamma']){
 const doc=await PDFDocument.create()
 for(let i=0;i<100;i++){
 const p=doc.addPage([595,842])
 for(let k=0;k<34;k++)p.drawText(name+' lecture page '+(i+1)+' question '+k+'  differential equations and integrals',{size:13,x:25,y:810-k*23})
 }
 const r=await fetch(base+'/api/import',{method:'POST',headers:{'x-filename':name+'.pdf','x-doctree-client':'test-suite'},body:await doc.save()})
 ids.push((await r.json()).doc.id)
}
await page.setViewport({width:1440,height:900})
await page.goto(base)
await page.waitForSelector('.doc-item')
const result=[]
for(let i=0;i<15;i++){
 const ms=await page.evaluate(id=>new Promise((ok,fail)=>{
 const item=document.querySelector('.doc-item[data-id="'+id+'"]')
 const start=performance.now()
 const timer=setTimeout(()=>fail(Error('no render')),6000)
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
 await new Promise(r=>setTimeout(r,250))
}
console.log(JSON.stringify(result))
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
assert.ok(await page.$eval('#pages .textLayer',l=>l.textContent.includes('Beta')))
console.log('PASS: scroll restoration, rapid switching, text layer')
await b.close();process.exit()
