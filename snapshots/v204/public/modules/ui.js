/* 通用 UI 小工具：提示条、状态栏、确认框、引用 chip、输入框自增高、图片压缩 */
import { $, trunc } from './util.js'
import { S } from './state.js'

const NO_ASK_REMOVE = 'dt:noAskRemove'

export function toast(msg, kind = 'ok') {
  const t = $('#toast')
  t.classList.toggle('err', kind === 'error')
  t.textContent = msg
  t.hidden = false
  clearTimeout(toast._t)
  toast._t = setTimeout(() => (t.hidden = true), 3800)
}

export function setStatus(t) {
  $('#status').textContent = t || ''
}

export function uiConfirm(text, { title = '确认', okText = '确定', danger = true } = {}) {
  const m = $('#confirm')
  if (!m) return Promise.resolve(window.confirm(text))
  $('#confirm-title').textContent = title
  $('#confirm-text').textContent = text
  const ok = $('#confirm-ok')
  const cancel = $('#confirm-cancel')
  ok.textContent = okText
  ok.classList.toggle('danger', danger)
  m.hidden = false
  ok.focus()
  return new Promise((resolve) => {
    const done = (v) => {
      m.hidden = true
      ok.removeEventListener('click', onOk)
      cancel.removeEventListener('click', onCancel)
      m.removeEventListener('click', onBackdrop)
      document.removeEventListener('keydown', onKey)
      // 弹窗关闭后把焦点交还输入框（同时重建一次输入上下文）
      resolve(v)
    }
    const onOk = () => done(true)
    const onCancel = () => done(false)
    const onBackdrop = (e) => {
      if (e.target === m) done(false)
    }
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        done(false)
      } else if (e.key === 'Enter' && document.activeElement !== cancel) {
        e.preventDefault()
        done(true)
      }
    }
    ok.addEventListener('click', onOk)
    cancel.addEventListener('click', onCancel)
    m.addEventListener('click', onBackdrop)
    document.addEventListener('keydown', onKey)
  })
}

export function confirmRemove(title) {
  if (localStorage.getItem(NO_ASK_REMOVE) === '1') return Promise.resolve(true)
  const m = $('#ask')
  if (!m) return uiConfirm(`把《${title}》移出列表？`, { title: '移出列表', okText: '移出' })
  $('#ask-text').textContent = `把《${title}》移出列表？\n提问树和对话会保留，下次导入同一份文件即可恢复。`
  $('#ask-never').checked = false
  m.hidden = false
  return new Promise((resolve) => {
    const done = (ok) => {
      m.hidden = true
      $('#ask-ok').removeEventListener('click', onOk)
      $('#ask-cancel').removeEventListener('click', onCancel)
      m.removeEventListener('click', onBackdrop)
      document.removeEventListener('keydown', onKey)
      if (ok && $('#ask-never').checked) localStorage.setItem(NO_ASK_REMOVE, '1')
      resolve(ok)
    }
    const onOk = () => done(true)
    const onCancel = () => done(false)
    const onBackdrop = (e) => { if (e.target === m) done(false) }
    const onKey = (e) => { if (e.key === 'Escape') done(false) }
    $('#ask-ok').addEventListener('click', onOk)
    $('#ask-cancel').addEventListener('click', onCancel)
    m.addEventListener('click', onBackdrop)
    document.addEventListener('keydown', onKey)
  })
}

export function updateChip() {
  const chip = $('#anchor-chip')
  const text = chip.querySelector('.chip-text')
  const a = S.pendingAnchor
  if (a) {
    chip.hidden = false
    const where =
      a.kind === 'answer' ? '回答片段' : a.kind === 'image' ? `第 ${a.page} 页框选` : a.page ? `第 ${a.page} 页` : '全文'
    // 追问回答时 quote 是空的，直接把「这条回答的问题」显示出来，
    // 否则永远显示“整段提问”，切换节点时看上去毫无变化（v149~v150 用户报过）
    const pendingNode = a.kind === 'answer' && a.nodeId ? S.tree.nodes?.[a.nodeId] : null
    const label = a.quote ? trunc(a.quote, 24) : pendingNode?.question ? trunc(pendingNode.question, 24) : '整段提问'
    text.textContent = `${where} · 「${label}」`
  } else {
    chip.hidden = true
  }

  // 当前挂着的追问节点加高亮，点不同节点时能立刻看出变化
  const armedId = S.pendingParent || (a?.kind === 'answer' ? a.nodeId : null)
  for (const el of document.querySelectorAll('#tree .node')) {
    el.classList.toggle('armed', Boolean(armedId) && el.dataset.id === armedId)
  }

  const sh = $('#shot-chip')
  if (S.pendingShot) {
    sh.hidden = false
    sh.querySelector('img').src = S.pendingShot
  } else {
    sh.hidden = true
  }
}

// 滑杆填充比例（到头时填满，不留空）
export function paintRange(el) {
  if (!el) return
  const min = Number(el.min || 0)
  const max = Number(el.max || 100)
  const v = Number(el.value)
  el.style.setProperty('--pct', ((v - min) / (max - min)) * 100 + '%')
}

// 把粘贴/拖进来的图片压成适合随问题发送的 dataURL：
// 长边 ≤1280、JPEG 0.85，通常 150~400KB，远低于服务端 2MB 的 body 上限。
export function readImageForAsk(file, maxSide = 1280, quality = 0.85) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\//.test(file.type || '')) {
      reject(new Error('不是图片文件'))
      return
    }
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      try {
        const scale = Math.min(1, maxSide / Math.max(img.naturalWidth || 1, img.naturalHeight || 1))
        const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale))
        const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale))
        const cv = document.createElement('canvas')
        cv.width = w
        cv.height = h
        const ctx = cv.getContext('2d')
        ctx.fillStyle = '#fff' // PNG 透明底转 JPEG 时垫白，避免文字变黑
        ctx.fillRect(0, 0, w, h)
        ctx.drawImage(img, 0, 0, w, h)
        resolve(cv.toDataURL('image/jpeg', quality))
      } catch (err) {
        reject(err)
      } finally {
        URL.revokeObjectURL(url)
      }
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('图片解码失败'))
    }
    img.src = url
  })
}

// 输入框跟着内容长高（以前 rows=2 固定高度，长问题要在框里滚动）
export function autoGrowComposer() {
  const q = $('#q')
  if (!q) return
  const min = 54
  const max = 170
  q.style.height = 'auto'
  const h = Math.max(min, Math.min(max, q.scrollHeight))
  q.style.height = h + 'px'
  q.style.overflowY = q.scrollHeight > max ? 'auto' : 'hidden'
}
