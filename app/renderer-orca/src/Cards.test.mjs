import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

let vite, RichCard, approval
before(async () => {
  vite = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, watch: null, ws: false },
  })
  // Legacy tool renderers register on window when Cards.tsx is imported.
  globalThis.window = {}
  try {
    const cards = await vite.ssrLoadModule('/src/Cards.tsx')
    RichCard = cards.RichCard
    approval = cards.approval
  } finally {
    delete globalThis.window
  }
})
after(() => vite?.close())

function renderCheck(preShip) {
  return renderToStaticMarkup(createElement(RichCard, {
    row: { work: { name: 'order_action_step', data: { orderId: '120081', preShip } } },
    w: {},
  }))
}

const checked = {
  matched: ['电话'],
  mismatches: [{ field: '备注', etsy: '有', dxm: '无' }],
}

test('单单发货前核对逐项显示未核对字段和原因', () => {
  const html = renderCheck({ ...checked, unchecked: ['收件人姓名', '商品 SKU/数量'] })
  assert.match(html, /<tr><td>电话<\/td><td colSpan="2">一致<\/td><\/tr>/)
  assert.match(html, /<tr><td>备注<\/td><td>有<\/td><td>无<\/td><\/tr>/)
  for (const field of ['收件人姓名', '商品 SKU/数量']) {
    assert.ok(html.includes(`<td>${field}</td><td colSpan="2">未核对：缺少核对所需的 Etsy 数据</td></tr>`))
  }
  assert.equal(html.match(/未核对/g)?.length, 2)
})

test('有 ADS 或旧记录没有未核对字段时保留原来的核对表', () => {
  const html = renderCheck({ ...checked, unchecked: [] })
  assert.equal(html, renderCheck(checked))
  assert.doesNotMatch(html, /未核对/)
  assert.equal(html.match(/<tbody>(.*?)<\/tbody>/)?.[1],
    '<tr><td>电话</td><td colSpan="2">一致</td></tr><tr><td>备注</td><td>有</td><td>无</td></tr>')
})

test('申请卡按工具状态判断，物流失败或待核对时即使聊天提出确认也不出现', () => {
  const rows = data => [
    { role: 'user', text: '同意保存 JPG' },
    { role: 'assistant', work: { name: 'order_action_step', ok: true, data } },
    { role: 'assistant', text: '是否申请运单号？' },
  ]
  assert.equal(approval(rows({ stage: 'done', logisticsError: '物流未改成' })), undefined)
  assert.equal(approval(rows({ stage: 'shipment-check' })), undefined)
  assert.equal(approval(rows({ stage: 'final', logisticsLabel: 'US 本地设置' })), undefined)
  const logistics = { packages: [{ readback: '实际渠道' }] }
  assert.equal(approval(rows({ stage: 'final', logistics, logisticsLabel: 'US 实际渠道' }))?.logistics, 'US 实际渠道')
})
