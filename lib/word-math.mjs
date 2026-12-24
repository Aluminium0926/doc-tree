const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math'
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const children = n => Array.from(n?.childNodes || []).filter(x => x.namespaceURI === M && x.nodeType === 1)
const child = (n,k) => children(n).find(x => x.localName === k)
function prop(n,k,fallback) {
  const p = child(child(n,n.localName+'Pr'),k)
  return p?.hasAttributeNS(M,'val') ? p.getAttributeNS(M,'val') : fallback
}
const ops = {'∑':'sum','∏':'prod','∫':'int','∬':'iint','∭':'iiint','∮':'oint','⋃':'bigcup','⋂':'bigcap'}
function literal(t) {
  if (/^(lim|sin|cos|tan|ln|log|max|min|exp|det|sup|inf)$/.test(t)) return '\\'+t+' '
  return t.replace(/[\\{}$%#&_~^⧵′]/gu,c=>({
    '\\':'\\backslash ', '⧵':'\\setminus ', '′':"'", '~':'\\sim ', '^':'\\wedge '
  })[c] || '\\'+c)
}
function tex(n) {
  if (!n) return ''
  const part = k => tex(child(n,k))
  const items = k => children(n).filter(x=>x.localName===k).map(tex)
  const script = () => (part('sub') ? '_{'+part('sub')+'}' : '') + (part('sup') ? '^{'+part('sup')+'}' : '')
  switch(n.localName) {
    case 't': return literal(n.textContent)
    case 'f': return '\\frac{'+part('num')+'}{'+part('den')+'}'
    case 'rad': return '\\sqrt'+(part('deg')?'['+part('deg')+']':'')+'{'+part('e')+'}'
    case 'sSub': case 'sSup': case 'sSubSup': return '{'+part('e')+'}'+script()
    case 'limLow': case 'limUpp': return part('e')+(n.localName==='limLow'?'_':'^')+'{'+part('lim')+'}'
    case 'nary': {
      const op = prop(n,'chr','∫')
      return (ops[op]?'\\'+ops[op]+' ':literal(op))+script()+' '+part('e')
    }
    case 'd': {
      const delim = c => c ? literal(c) : '.'
      return '\\left'+delim(prop(n,'begChr','('))+' '+items('e').join(literal(prop(n,'sepChr','|')))+'\\right'+delim(prop(n,'endChr',')'))+' '
    }
    case 'm': return '\\begin{matrix}'+items('mr').join('\\\\ ')+'\\end{matrix}'
    case 'mr': return items('e').join(' & ')
    case 'eqArr': return '\\begin{aligned}'+items('e').join('\\\\ ')+'\\end{aligned}'
    case 'bar': return (prop(n,'pos','top')==='bot'?'\\underline':'\\overline')+'{'+part('e')+'}'
    case 'acc': return '\\'+({'̂':'hat','⃗':'vec','̇':'dot','̈':'ddot','̃':'tilde','̅':'bar'}[prop(n,'chr','̂')]||'hat')+'{'+part('e')+'}'
    default: return children(n).filter(x=>!x.localName.endsWith('Pr')).map(tex).join('')
  }
}

// Replace only math nodes. Mammoth still handles ordinary runs, tables and paragraph order.
export async function prepareWord(buf, ZIP, Parser, Serializer) {
  const zip = await ZIP.loadAsync(buf)
  const file = zip.file('word/document.xml')
  if (!file) return {buf}
  const xml = await file.async('string')
  if (!xml.includes(':oMath')) return {buf}
  const doc = new Parser().parseFromString(xml,'application/xml')
  const equations = Array.from(doc.getElementsByTagNameNS(M,'oMath'))
  if (!equations.length) return {buf}
  function replace(node, value) {
    const run = doc.createElementNS(W,'w:r')
    const t = doc.createElementNS(W,'w:t')
    t.appendChild(doc.createTextNode(value))
    run.appendChild(t)
    node.parentNode.replaceChild(run,node)
  }
  const blocks = new Set()
  for (const eq of equations) {
    const p = eq.parentNode
    if (p.namespaceURI===M && p.localName==='oMathPara') blocks.add(p)
    else replace(eq,'\\('+tex(eq)+'\\)')
  }
  for (const p of blocks) replace(p,children(p).filter(x=>x.localName==='oMath').map(x=>'\\['+tex(x)+'\\]').join(' '))
  zip.file('word/document.xml',new Serializer().serializeToString(doc))
  return {buf:await zip.generateAsync({type:'arraybuffer'}), math:true}
}
