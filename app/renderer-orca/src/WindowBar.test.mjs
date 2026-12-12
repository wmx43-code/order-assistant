import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

test('窗口顶栏仅显示前进和后退，保留先打开技能再加载会话的导航记录和管家范围', async t => {
  const vite = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)), configFile: false,
    resolve: { alias: { '@': fileURLToPath(new URL('.', import.meta.url)) } },
    server: { middlewareMode: true, watch: null, ws: false },
  })
  t.after(() => vite.close())
  const { visit, WindowBar } = await vite.ssrLoadModule('/src/WindowBar.tsx')
  const page = { root: '', task: '', skills: false }
  let history = visit({ pages: [], index: -1 }, page)
  history = visit(history, { ...page, skills: true })
  history = visit(history, { ...page, root: 'manager', skills: true })
  assert.deepEqual(history.pages[0], { ...page, root: 'manager' })
  assert.equal(history.index, 1)
  const task = { root: 'manager', task: 'child', skills: false }
  history = visit({ ...history, index: 0 }, task)
  assert.deepEqual(history.pages, [{ ...page, root: 'manager' }, task])
  assert.equal(visit(history, task), history)
  assert.equal(visit(history, { ...page, root: 'child' }).pages.length, 3)
  for (const platform of ['win32', 'darwin']) {
    const html = renderToStaticMarkup(createElement(WindowBar, {
      bar: { platform }, w: { rootId: '', selected: '', sessions: [] }, skills: false,
    }))
    assert.deepEqual([...html.matchAll(/<button[^>]*aria-label="([^"]+)"/g)].map(m => m[1]), ['后退','前进'])
    assert.doesNotMatch(html, /文件|编辑|视图|帮助|切换左栏|切换右栏/)
    const withUpdate = (stage,percent=0) => renderToStaticMarkup(createElement(WindowBar, {
      bar: { platform }, w: { rootId: '', selected: '', sessions: [], api:{updater:{updateAndRestart(){}}} },
      update: {hasUpdate:true,latestVersion:'1.2.15',downloadUrl:'https://github.com/example',stage,percent},
    }))
    assert.match(withUpdate('available'), /更新至 v1\.2\.15/)
    assert.match(withUpdate('downloading',42), /window-update" disabled=""[^>]*>.*下载中 42%/)
    assert.match(withUpdate('verifying'), /正在校验/)
    assert.match(withUpdate('installing'), /正在重启/)
    assert.match(withUpdate('error'), /重试更新/)
  }
})
