import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

test('主页三个分区默认展开，独立恢复折叠状态，保留计数和店铺管理入口', async t => {
  const vite = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    configFile: false,
    resolve: { alias: { '@': fileURLToPath(new URL('.', import.meta.url)) } },
    server: { middlewareMode: true, watch: null, ws: false },
  })
  t.after(() => vite.close())
  const prefs = new Map()
  globalThis.window = { localStorage: { getItem: key => prefs.get(key) } }
  t.after(() => { delete globalThis.window })
  const { Panels } = await vite.ssrLoadModule('/src/Panels.tsx')
  const w = {
    api: { managers: { setShops() {} } }, manager: { id: 'm', managedShops: ['a'] },
    sessions: [], shops: [{ envId: 'a' }], pending: [{ requestId: 'p', summary: '待确认操作' }], working: true,
  }
  function render() {
    const html = renderToStaticMarkup(createElement(Panels, { w, tab: 'home' }))
    return [...html.matchAll(/<section>(.*?)<\/section>/gs)].map(([, section]) => {
      const [, expanded, id] = section.match(/aria-expanded="(true|false)" aria-controls="([^"]+)"/)
      assert.ok(section.includes(`<div id="${id}"${expanded === 'true' ? '' : ' hidden=""'}>`))
      return { open: expanded === 'true', section }
    })
  }
  assert.deepEqual(render().map(x => x.open), [true, true, true])
  prefs.set('orca-ui-home-items-open', 'false')
  const groups = render()
  assert.deepEqual(groups.map(x => x.open), [true, false, true])
  assert.match(groups[1].section, /事项<span class="count">2<\/span>/)
  prefs.set('orca-ui-home-shops-open', 'false')
  prefs.set('orca-ui-home-automations-open', 'false')
  prefs.set('orca-ui-home-items-open', 'true')
  const restored = render()
  assert.deepEqual(restored.map(x => x.open), [false, true, false])
  assert.match(restored[0].section, /<\/button><button[^>]*aria-label="管理负责的店铺".*<\/h3>/)
})
