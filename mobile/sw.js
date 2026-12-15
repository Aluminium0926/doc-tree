// 离线缓存：应用外壳优先缓存，接口与模型代理走网络
// 同源可能部署多个子路径（甚至其他应用），缓存名必须带注册作用域；
// 根路径沿用历史名称 doctree-v4，保证旧版本升级时能清掉 doctree-v3。
const SCOPE_PATH = new URL(self.registration.scope).pathname
const SCOPE_TAG = SCOPE_PATH === '/' ? '' : encodeURIComponent(SCOPE_PATH.replace(/\/+$/, '')) + '-'
const CACHE = `doctree-${SCOPE_TAG}v4`
const CACHE_PREFIX = `doctree-${SCOPE_TAG}`
const SHELL = [
  './',
  './index.html',
  './app.js',
  './chem.js',
  './plot.js',
  './theme.js',
  './style.css',
  './mobile.css',
  './icon.svg',
  './manifest.webmanifest',
  './modules/state.js',
  './modules/api.js',
  './modules/sse.js',
  './modules/util.js',
  './modules/ui.js',
  './modules/markdown.js',
  './modules/tree.js',
  './modules/search.js',
  './src/bootstrap.js',
  './src/polyfills.js',
  './src/api.js',
  './src/config.js',
  './src/db.js',
  './src/extract.js',
  './src/llm.js',
  './src/context.mjs',
  './src/usage.js',
  './src/ppt.js',
  './src/websearch.js',
  './vendor/pdf.min.mjs',
  './vendor/pdf.worker.wrapper.mjs',
  './vendor/pdf.worker.min.mjs',
  './vendor/marked.esm.js',
  './vendor/mammoth.browser.min.js'
]

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()))
})

function isOwnOldCache(key) {
  if (!key.startsWith(CACHE_PREFIX) || key === CACHE) return false
  return /^v\d+$/.test(key.slice(CACHE_PREFIX.length))
}

async function matchOwn(request) {
  const cache = await caches.open(CACHE)
  return cache.match(request, { ignoreSearch: true })
}

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter(isOwnOldCache).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  if (e.request.method !== 'GET') return
  if (url.pathname.startsWith('/proxy/') || url.pathname.startsWith('/api/')) return
  // LibreOffice WASM 体积很大，交给浏览器缓存，避免 Service Worker 克隆 200MB 响应
  if (url.pathname.startsWith('/vendor/libreoffice/')) return
  if (url.origin !== location.origin) return

  const shell = e.request.mode === 'navigate' || /\/(app\.js|style\.css|mobile\.css|theme\.js|index\.html)$/.test(url.pathname)
  if (shell) {
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone()
            caches.open(CACHE).then((c) => c.put(e.request, copy))
          }
          return res
        })
        .catch(() => matchOwn(e.request))
    )
    return
  }

  e.respondWith(
    matchOwn(e.request).then((hit) => {
      if (hit) return hit
      return fetch(e.request).then((res) => {
        if (res.ok && res.type === 'basic') {
          const copy = res.clone()
          caches.open(CACHE).then((c) => c.put(e.request, copy))
        }
        return res
      })
    })
  )
})
