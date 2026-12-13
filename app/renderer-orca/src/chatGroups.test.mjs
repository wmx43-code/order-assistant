import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

let vite, groupChatTurns
before(async () => {
  vite = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, watch: null, ws: false },
  })
  const mod = await vite.ssrLoadModule('/src/chatGroups.ts')
  groupChatTurns = mod.groupChatTurns
})
after(() => vite?.close())

test('Canva 人机验证暂停对应订单，保存 JPG 只重试下载',()=>{
  const [turn]=groupChatTurns([
    {id:'u',role:'user',text:'开始批量出图，订单 9000100001、9000100002。'},
    {id:'a',role:'assistant',text:'#9000100001 Canva 待验证：请手动完成人机验证。\n\n#9000100002 Canva 待验证（保存 JPG）：请手动完成人机验证。'},
  ],false)
  assert.deepEqual(turn.orders.map(o=>[o.status,o.statusText,o.pendingAction]),[
    ['waiting','Canva 待验证','verify-canva'],['waiting','Canva 待验证','retry-jpg'],
  ])
})

test('重试 JPG 完成后只能先核对物流',()=>{
  const [turn]=groupChatTurns([
    {id:'u',role:'user',text:'#9000100001 重试保存 JPG'},
    {id:'a',role:'assistant',text:'#9000100001 已保存\n- test.jpg\n\n#9000100001 待补齐核对，请点击「重新核对」再继续。'},
  ],false)
  assert.equal(turn.orders[0].pendingAction,'recheck')
})

test('网格不完整时用重新读取素材按钮，避免误判为商品缺图',()=>{
  const [turn]=groupChatTurns([
    {id:'u',role:'user',text:'开始批量出图，订单 9000100001。'},
    {id:'a',role:'assistant',text:'#9000100001 素材加载待重试：《厨房》Canva 页面网格只加载了 0 / 35 页。请稍后点击「重新读取素材」。'},
  ],false)
  assert.equal(turn.orders[0].status,'waiting')
  assert.equal(turn.orders[0].pendingAction,'retry-canva')
})

test('缺素材有专门的等待和重试入口，连接故障仍可区分', () => {
  const [turn]=groupChatTurns([
    {id:'u',role:'user',text:'开始批量出图，订单 9000100001、9000100002。'},
    {id:'a',role:'assistant',text:'#9000100001 DEMO-1 待补素材：请补充图案表 2 号后重试\n\n#9000100002 失败：Canva 样例无法打开：net::ERR_CONNECTION_CLOSED'},
  ],false)
  assert.deepEqual(turn.orders.map(o=>[o.status,o.pendingAction]),[['waiting','missing-style'],['failed','failed']])
  assert.equal(turn.orders[0].statusText,'待补素材')
  assert.equal(turn.orders[0].sku,'DEMO-1')
})

test('Canva 下载菜单失败提供重试保存，普通出图失败保留重新出图', () => {
  const [turn] = groupChatTurns([
    {id:'a',role:'user',text:'同意保存 JPG'},
    {id:'b',role:'assistant',text:'#9000100001 失败：Canva 第 1 页：分享菜单中未找到下载\n\n#9000100002 失败：制作预览失败'},
  ],false)
  assert.deepEqual(turn.orders.map(o=>o.pendingAction),['retry-jpg','failed'])
})

test('批量出图按订单拆分为一单一个折叠框，共享图册与 Canva 预览归入对应订单', () => {
  const messages = [
    { id: 'u1', role: 'user', text: '开始批量出图，订单 9000100001、9000100002、9000100003。' },
    { id: 't1', role: 'tool', work: { id: 't1', name: 'load_skill', args: { name: 'shipper-artwork' }, ok: true } },
    {
      id: 'a1',
      role: 'assistant',
      text: [
        '已通过店小秘实时列表核实订单归属。Etsy 本地快照时间：2026-12-11T14:02:14.411Z。',
        '#9000100001 正在生成预览（第 1 件）。',
        'Etsy 商品 8800000001《Demo Scoop》\n- #9000100001：DEMO-SKU-1 1 件，Font 1、Design 1，刻字“Alice”',
      ].join('\n\n'),
    },
    {
      id: 't2',
      role: 'tool',
      work: {
        id: 't2',
        name: 'browser_screenshot',
        ok: true,
        data: { kind: 'screenshot', title: 'DEMO-SKU-1 · Etsy 商品图册', url: 'https://www.etsy.com/listing/8800000001' },
      },
    },
    {
      id: 't3',
      role: 'tool',
      work: {
        id: 't3',
        name: 'browser_screenshot',
        ok: true,
        data: { kind: 'screenshot', title: 'Canva · 9000100001 · 实物效果图' },
      },
    },
    {
      id: 't4',
      role: 'tool',
      work: {
        id: 't4',
        name: 'browser_screenshot',
        ok: true,
        data: { kind: 'screenshot', title: 'Canva · 9000100001 · 刻字稿' },
      },
    },
    {
      id: 'a2',
      role: 'assistant',
      text: [
        '#9000100002 DEMO-SKU-2 刻字待确认。候选：Font 1、Design 1。请带单号回复。',
        '#9000100003 失败：制作并核对两页预览失败（第 1 件）：第 1 页的文字、图案或产品图层未匹配',
        '失败 1 单（#9000100003 制作并核对两页预览失败（第 1 件）：第 1 页的文字、图案或产品图层未匹配）。',
        '已出图 1 单（#9000100001）。这些样品是否通过并保存 JPG？',
      ].join('\n\n'),
    },
    {
      id: 't5',
      role: 'tool',
      work: { id: 't5', name: 'etsy_listing_verification', ok: true, data: { kind: 'etsy-listing-verification' } },
    },
  ]

  const turns = groupChatTurns(messages, false)
  assert.equal(turns.length, 1)
  const turn = turns[0]
  assert.equal(turn.kind, 'turn')
  assert.equal(turn.mode, 'orders')
  assert.equal(turn.prep.length, 2) // load_skill + 核实订单归属
  assert.deepEqual(
    turn.orders.map((o) => [o.orderId, o.sku, o.status, o.previewCount]),
    [
      ['9000100001', 'DEMO-SKU-1', 'ready', 2],
      ['9000100002', 'DEMO-SKU-2', 'waiting', 0],
      ['9000100003', undefined, 'failed', 0],
    ],
  )
  // 互动验证卡片保持在外部
  assert.equal(turn.interactive.length, 1)
  assert.equal(turn.interactive[0].id, 't5')
  // 冗余的失败重复汇总被收起，保留最终确认问题
  assert.equal(turn.summary.length, 1)
  assert.match(turn.summary[0].text, /这些样品是否通过并保存 JPG/)
  assert.doesNotMatch(turn.summary[0].text, /失败 1 单/)
})

test('进行中的批量任务展示实时处理状态，普通一问一答不套折叠框', () => {
  const turns = groupChatTurns(
    [
      { id: 'u0', role: 'user', text: '你好' },
      { id: 'a0', role: 'assistant', text: '你好，有什么可以帮你的？' },
      { id: 'u1', role: 'user', text: '开始批量出图，订单 9000100001。' },
      { id: 'a1', role: 'assistant', text: '#9000100001 正在新建 20 × 20 cm 画布。' },
    ],
    true,
  )
  assert.equal(turns.length, 2)
  assert.equal(turns[0].mode, 'plain')
  assert.equal(turns[1].mode, 'orders')
  assert.equal(turns[1].orders[0].status, 'running')
  assert.match(turns[1].orders[0].statusText, /正在新建 20 × 20 cm 画布/)
})

test('非订单的多步骤工具调用归拢到处理过程折叠框，最终答复留在外面', () => {
  const turns = groupChatTurns(
    [
      { id: 'u1', role: 'user', text: '帮我查下桌面有哪些文件' },
      { id: 't1', role: 'tool', work: { id: 't1', name: 'list_files', ok: true } },
      { id: 'a1', role: 'assistant', text: '先查看一下目录结构…' },
      { id: 't2', role: 'tool', work: { id: 't2', name: 'read_file', ok: true } },
      { id: 'a2', role: 'assistant', text: '桌面上共有 3 个文档。' },
    ],
    false,
  )
  assert.equal(turns.length, 1)
  assert.equal(turns[0].mode, 'activity')
  assert.equal(turns[0].activityItems.length, 3)
  assert.equal(turns[0].summary.length, 1)
  assert.equal(turns[0].summary[0].text, '桌面上共有 3 个文档。')
})
