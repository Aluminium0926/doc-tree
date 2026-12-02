import fs from 'node:fs'
const p = process.env.TEMP + '/dt-shots-data/config.json'
const cfg = JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''))
cfg.apiKey = ''
cfg.pageImage = 'never'
fs.writeFileSync(p, JSON.stringify(cfg, null, 2))
console.log('patched: key=', cfg.apiKey.length, 'pageImage=', cfg.pageImage)
