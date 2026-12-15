// 给 Windows exe 写入正确的版本资源与图标
// 背景：本机 rcedit 报 "Unable to commit changes"（electron-packager 也因此失败），
// 改用纯 JS 的 resedit 直接改 PE 资源。
// 用法：node scripts/patch-exe.mjs <DocTree.exe> [version] [icon.ico]
import fs from 'node:fs'
import path from 'node:path'
import * as R from 'resedit'

const exePath = process.argv[2]
const argIcon = process.argv[4] || (/[.]ico$/i.test(process.argv[3] || '') ? process.argv[3] : '')
const iconPath = argIcon || path.join(process.cwd(), 'desktop', 'icon.ico')
if (!exePath || !fs.existsSync(exePath)) {
  console.error('patch-exe: 找不到 exe:', exePath)
  process.exit(1)
}
const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'))
const version = (process.argv[3] && !/[.]ico$/i.test(process.argv[3])) ? process.argv[3] : pkg.version
const [major, minor, patch] = version.split('.').map((n) => Number(n) || 0)

const exe = R.NtExecutable.from(fs.readFileSync(exePath))
const res = R.NtExecutableResource.from(exe)

// 1) VERSIONINFO
const infos = R.Resource.VersionInfo.fromEntries(res.entries)
if (infos.length) {
  const vi = infos[0]
  const langs = vi.getAllLanguagesForStringValues()
  const lang = langs[0] || { lang: 1033, codepage: 1200 }
  vi.setStringValues(lang, {
    ProductName: '文档树 DocTree',
    FileDescription: '文档树 · 本地文档阅读器',
    CompanyName: 'DocTree',
    OriginalFilename: 'DocTree.exe',
    InternalName: 'DocTree',
    LegalCopyright: 'Copyright (C) 2026 DocTree'
  })
  vi.setFileVersion(major, minor, patch, 0)
  vi.setProductVersion(major, minor, patch, 0)
  vi.outputToResourceEntries(res.entries)
}

// 2) 图标
if (fs.existsSync(iconPath)) {
  const icon = R.Data.IconFile.from(fs.readFileSync(iconPath))
  const groups = R.Resource.IconGroupEntry.fromEntries(res.entries)
  const g = groups[0]
  R.Resource.IconGroupEntry.replaceIconsForResource(
    res.entries,
    g ? g.id : 1,
    g ? g.lang : 1033,
    icon.icons.map((i) => i.data)
  )
}

res.outputResource(exe)
fs.writeFileSync(exePath, Buffer.from(exe.generate()))
console.log('patched:', exePath, 'version', version)
