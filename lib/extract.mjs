// 文档解析：PDF（pdfjs legacy，含 CID/中文 cmap）、docx（mammoth）、md/txt
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/* pdf.js 在同一个 Node 进程里只能有一个版本：它把 fake worker 挂在 globalThis.pdfjsWorker 上。
 * 页面栅格化用的 pdf-to-img 自带 pdfjs 6.4.299，而根依赖是 4.10.38，
 * 先渲染页面再解析 PDF 就会报 "API 4.10.38 vs Worker 6.4.299"（v186 用户拖 PPTX 触发）。
 * 所以文本提取也用 pdf-to-img 旁边那份，保证两边同版本。 */
function resolvePdfjs() {
  try {
    const main = require.resolve('pdf-to-img')
    const entry = require.resolve('pdfjs-dist/legacy/build/pdf.mjs', { paths: [path.dirname(main)] })
    return { entry, dir: path.resolve(path.dirname(entry), '..', '..') }
  } catch {
    const entry = require.resolve('pdfjs-dist/legacy/build/pdf.mjs')
    return { entry, dir: path.resolve(path.dirname(entry), '..', '..') }
  }
}

export const SUPPORTED_EXT = new Set(['.pdf', '.docx', '.doc', '.md', '.markdown', '.txt', '.pptx', '.ppt', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'])

export function kindOf(ext) {
  if (ext === '.pdf') return 'pdf'
  if (ext === '.docx' || ext === '.doc') return 'docx'
  if (ext === '.md' || ext === '.markdown') return 'md'
  if (ext === '.pptx') return 'pptx'
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'].includes(ext)) return 'image'
  return 'text'
}

export async function extract(buf, ext) {
  const kind = kindOf(ext)
  if (kind === 'pdf') return { kind, pages: await extractPdf(buf) }
  if (kind === 'docx') return { kind, pages: await extractDocx(buf) }
  if (kind === 'pptx') return { kind, pages: await extractPptx(buf) }
  if (kind === 'image') return { kind, pages: await extractImage(buf) }
  const text = decodeText(buf)
  return { kind, pages: [{ no: 1, text: clean(text) }] }
}

function clean(s) {
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

async function extractPdf(buf) {
  const { entry, dir } = resolvePdfjs()
  const pdfjs = await import(pathToFileURL(entry).href)
  const task = pdfjs.getDocument({
    data: new Uint8Array(buf),
    // 6.x 要求 file:// URL（且必须带结尾斜杠）
    cMapUrl: pathToFileURL(path.join(dir, 'cmaps') + path.sep).href,
    cMapPacked: true,
    standardFontDataUrl: pathToFileURL(path.join(dir, 'standard_fonts') + path.sep).href,
    isEvalSupported: false,
    useSystemFonts: false,
    verbosity: 0
  })
  const doc = await task.promise

  const pages = []
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i)
    const tc = await page.getTextContent()
    let text = ''
    for (const it of tc.items) {
      if (typeof it.str !== 'string') continue
      text += it.str
      if (it.hasEOL) text += '\n'
    }
    const vp = page.getViewport({ scale: 1 })
    pages.push({ no: i, text: clean(text), w: vp.width, h: vp.height })
  }
  try { await doc.destroy?.() } catch {}
  try { await task.destroy?.() } catch {}
  return pages
}

async function extractDocx(buf) {
  const mammoth = (await import('mammoth')).default
  const { prepareWord } = await import('./word-math.mjs')
  const { DOMParser, XMLSerializer } = require('@xmldom/xmldom')
  const word = await prepareWord(buf, require('jszip'), DOMParser, XMLSerializer)
  const { value } = await mammoth.extractRawText({ buffer: Buffer.from(word.buf) })
  // 按空行切成小节，便于检索；仍视为单页文档
  return [{ no: 1, text: clean(value), wordMath: !!word.math }]
}

function decodeXml(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

async function extractPptx(buf) {
  const JSZip = (await import('jszip')).default
  const zip = await JSZip.loadAsync(Buffer.from(buf))
  const slides = Object.keys(zip.files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(a.match(/(\d+)\.xml$/)[1]) - Number(b.match(/(\d+)\.xml$/)[1]))
  if (!slides.length) throw new Error('这个 PPTX 里没有找到幻灯片')
  const out = []
  for (let i = 0; i < slides.length; i++) {
    const xml = await zip.file(slides[i]).async('string')
    const texts = [...xml.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)].map((m) => decodeXml(m[1]))
    const body = texts.join('\n').trim()
    out.push(`## 第 ${i + 1} 页\n\n${body || '（本页没有文字）'}`)
  }
  return [{ no: 1, text: clean(out.join('\n\n---\n\n')) }]
}

function decodeText(buf) {
  const b = Buffer.from(buf)
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2))
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2))
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b).replace(/^\uFEFF/, '')
  } catch {
    try {
      return new TextDecoder('gbk').decode(b)
    } catch {
      return b.toString('utf8')
    }
  }
}

async function extractImage(buf) {
  const { loadImage } = await import('@napi-rs/canvas')
  const img = await loadImage(Buffer.from(buf))
  return [{ no: 1, text: '', w: img.width, h: img.height }]
}
