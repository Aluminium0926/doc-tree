import { test } from 'node:test'
import assert from 'node:assert/strict'
import ZIP from 'jszip'
import {extract} from '../lib/extract.mjs'
import katex from 'katex'
async function sample(body) {
  const z = new ZIP()
  z.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>'+body+'</w:p></w:body></w:document>')
  return (await extract(await z.generateAsync({type:'nodebuffer'}),'.docx')).pages[0]
}
const t = s => '<m:r><m:t>'+s+'</m:t></m:r>'
const run = '<w:r><w:t>Before</w:t></w:r>'
test('ordinary Word text',async()=>assert.equal((await sample(run)).text,'Before'))
test('inline formula retains position',async()=>{
 const p=await sample(run+'<m:oMath>'+t('x&lt;y')+'</m:oMath>'+run)
 assert.equal(p.text,'Before\\(x<y\\)Before')
 assert.equal(p.wordMath,true)
})
test('display fraction and radical',async()=>{
 const p=await sample('<m:oMathPara><m:oMath><m:f><m:num>'+t('1')+'</m:num><m:den><m:rad><m:e>'+t('2')+'</m:e></m:rad></m:den></m:f></m:oMath></m:oMathPara>')
 assert.equal(p.text,'\\[\\frac{1}{\\sqrt{2}}\\]')
 katex.renderToString(p.text.slice(2,-2))
})
