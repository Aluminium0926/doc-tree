import fs from 'node:fs'
import assert from 'node:assert/strict'
import {PDFDocument} from 'pdf-lib'
const dir=process.argv[2]
assert.equal(fs.readdirSync(dir).length,0)
process.env.DOCTREE_DATA=dir
process.env.PORT='4447'
process.env.HOST='127.0.0.1'
await import('../server.mjs')
const base='http://127.0.0.1:4447'
for(const name of ['Alpha','Beta','Gamma']){
 const doc=await PDFDocument.create()
 for(let i=0;i<100;i++){
 const p=doc.addPage([595,842])
 for(let k=0;k<34;k++)p.drawText(name+' lecture page '+(i+1)+' question '+k+'  differential equations and integrals',{size:13,x:25,y:810-k*23})
 }
 const r=await fetch(base+'/api/import',{method:'POST',headers:{'x-filename':name+'.pdf','x-doctree-client':'test-suite'},body:await doc.save()})
 assert.ok((await r.json()).doc.id)
}
process.exit()
