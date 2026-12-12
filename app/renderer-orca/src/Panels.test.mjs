import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

test('管家主页保留折叠偏好、计数和店铺管理，兼容旧派单回执并显示任务及定时状态', async t => {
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
    managed: [{id:'k'},{id:'art'}],
    inboxRows: [
      {id:'1',kind:'reply',childId:'k',roleName:'客服',title:'Emma',statusText:'回复审批'},
      {id:'2',kind:'design',childId:'art',roleName:'美术',title:'木勺套装',statusText:'方案审批'},
    ],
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
  prefs.set('orca-ui-home-inbox-open', 'false')
  const groups = render()
  assert.deepEqual(groups.map(x => x.open), [true, false, true])
  assert.match(groups[1].section, /待处理事项<span class="count">3<\/span>/)
  assert.match(groups[1].section,/客服 · 回复审批.*Emma.*美术 · 方案审批.*木勺套装/s)
  assert.doesNotMatch(groups[1].section,/正在回复|已完成/)
  w.inboxRows=[]
  w.pending=[]
  assert.match(render()[1].section,/暂无待办事项/)
  prefs.set('orca-ui-home-shops-open', 'false')
  prefs.set('orca-ui-home-automations-open', 'false')
  prefs.set('orca-ui-home-inbox-open', 'true')
  const restored = render()
  assert.deepEqual(restored.map(x => x.open), [false, true, false])
  assert.match(restored[0].section, /<\/button><button[^>]*aria-label="管理负责的店铺".*<\/h3>/)
  const { ManagerReceipt, ManagerTasks } = await vite.ssrLoadModule('/src/ManagerTasks.tsx')
  const shop = {envId:'a',displayName:'演示店'}
  const member = {id:'worker',shop,shopRole:'shipper',title:'发货员'}
  const task = {...member,id:'task',taskParentId:member.id,taskMeta:{orderIds:['9000100001'],status:'waiting',statusText:'待保存 JPG'}}
  const context = {...w, managed:[member,task], roles:[], shops:[shop], needsPermission:()=>false, sessionBusy:()=>false}
  const payload = {kind:'task-dispatch',parentSessionId:'worker',tasks:[{sessionId:'task'},{sessionId:'outside'}]}
  for (const receipt of [{summary:JSON.stringify(payload)}, {tasks:payload.tasks}]) {
    const card = renderToStaticMarkup(createElement(ManagerReceipt,{w:context,receipt:{childId:'worker',...receipt}}))
    assert.match(card,/演示店 · 发货员/)
    assert.match(card,/#9000100001/)
    assert.match(card,/待保存 JPG/)
    assert.doesNotMatch(card,/task-dispatch|outside/)
  }
  const nav = renderToStaticMarkup(createElement(ManagerTasks,{w:{...context,selected:'task'}}))
  assert.match(nav,/返回管家/)
  assert.match(nav,/1 待处理/)
  const {scheduleLabel} = await vite.ssrLoadModule('/src/OneTimeTask.tsx')
  const timer = {schedule:{kind:'once'},scheduledAt:Date.now(),enabled:true}
  assert.match(scheduleLabel(timer),/一次性.*待执行/)
  assert.match(scheduleLabel({...timer,enabled:false,lastRunAt:Date.now(),lastResult:{ok:true}}),/已执行/)
})
