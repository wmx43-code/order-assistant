import { useState } from 'react'
import { ChartColumn, Lightbulb, LoaderCircle, RefreshCw, Search, TrendingUp } from 'lucide-react'
import type { TrendAnalysis } from './MeishuCard'
import './shop-sales.css'

const clock = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

export function ShopSales({ trends, busy, syncing, onSync, topic, capturing, onRegenerate, onSearch }: {
  trends?: TrendAnalysis
  busy: boolean
  syncing: boolean
  onSync: () => void
  topic: string
  capturing: boolean
  onRegenerate: () => void
  onSearch: (title: string) => void
}) {
  const [metric, setMetric] = useState<'units' | 'orders'>('units')
  const [bySku, setBySku] = useState(true)
  const [all, setAll] = useState(false)
  const data = trends?.sales
  const rows = data ? (bySku ? data.products : data.listings) : []
  const peak = Math.max(1, ...(data?.days || []).map(d => d[metric]))
  const amount = data?.revenue == null ? null : new Intl.NumberFormat('zh-CN', {
    style: 'currency', currency: data.currency, currencyDisplay: 'narrowSymbol',
  }).format(data.revenue)
  return (
    <section className="shop-sales" aria-label="本店近七天销量">
      <header>
        <div>
          <h3>{data?.stale ? '上次同步' : '近 7 天'}</h3>
          <small>{data ? data.days[0].date.slice(5) + ' 至 ' + data.days[6].date.slice(5) + ' ' + clock.format(new Date(data.asOf)) + ' · 北京时间' : '含今天 · 北京时间'}</small>
        </div>
        <button type="button" className="primary" disabled={busy} onClick={onSync}>
          {syncing ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}
          {syncing ? '正在同步…' : '同步店小秘'}
        </button>
      </header>
      {!data ? (
        <div className="sales-empty">
          <ChartColumn />
          <strong>{syncing ? '正在核对本店订单' : '查看本店销量与热销商品'}</strong>
          <p>在专用 Edge 登录店小秘后，点击「同步店小秘」读取本店近 7 天的订单。</p>
        </div>
      ) : <>
        {data.stale && <p className="order-warning">上次同步日期为 {data.days[6].date}，请重新同步后查看近 7 天的建议。</p>}
        <div className="sales-chart">
          <div className="sales-stats">
            <button type="button" aria-pressed={metric === 'units'} onClick={() => setMetric('units')}>销量 · 件<strong>{data.units}</strong></button>
            <button type="button" aria-pressed={metric === 'orders'} onClick={() => setMetric('orders')}>订单 · 单<strong>{data.orders}</strong></button>
            {amount !== null ? <span>订单金额 · {data.currency}<strong>{amount}</strong></span> : <span>已售商品<strong>{data.products.length}</strong></span>}
          </div>
          <div className="sales-days" role="group" aria-label={metric === 'units' ? '每日销量' : '每日订单数'}>
            {data.days.map(d => (
              <div key={d.date} title={d.date + ' · ' + d.orders + ' 单 · ' + d.units + ' 件'}>
                <b>{d[metric]}</b>
                <i data-peak={d[metric] === peak} style={{height: d[metric] / peak * 82 + 'px'}} />
                <small>{d.date.slice(5).replace('-', '/')}</small>
              </div>
            ))}
          </div>
        </div>
        <small>按下单日统计已付款商品，剔除取消、退款、赠品等{data.excluded ? '，排除 ' + data.excluded + ' 个包裹' : ''}。今天尚未结束。</small>
        <header>
          <h3>热销商品</h3>
          <div className="sales-switch">
            <button type="button" aria-pressed={bySku} onClick={() => { setBySku(true); setAll(false) }}>按 SKU</button>
            <button type="button" aria-pressed={!bySku} onClick={() => { setBySku(false); setAll(false) }}>按链接</button>
          </div>
        </header>
        {!bySku && data.missingListingUnits > 0 && <small>{data.missingListingUnits} 件缺少链接，仅计入商品排行。</small>}
        {!data.units && <p>这 7 天没有符合条件的成交记录。</p>}
        <ol className="sales-ranking">
          {rows.slice(0, all ? undefined : 5).map((row, i) => (
            <li key={row.key}>
              <small>{i + 1}</small>
              <div>
                <div className="sales-line">
                  <strong>{bySku ? row.key : '#' + row.key}</strong>
                  <span>{row.orders} 单 · <b>{row.units} 件</b></span>
                </div>
                <div title={row.title} className="sales-product">{row.title}</div>
                <div className="sales-track"><i style={{width: (row.units / rows[0].units * 100) + '%'}} /></div>
              </div>
              <button type="button" title="用商品标题查竞品，可先修改关键词" aria-label={'查找同类趋势 ' + row.key}
                onClick={() => onSearch((row.title || row.key).split(/[,，|]/)[0].trim())}><Search /></button>
            </li>
          ))}
        </ol>
        {rows.length > 5 && <button type="button" className="sales-more" onClick={() => setAll(!all)}>{all ? '收起排行' : '查看全部 ' + rows.length + ' 款'}</button>}
      </>}
      <div className="sales-actions">
        <h3><Lightbulb />下一步建议</h3>
        {trends?.nextSteps?.length ? <ol>{trends.nextSteps.map(step => <li key={step}>{step}</li>)}</ol>
          : <p>同步本店销量后，结合近 7 天的竞品趋势查看建议。</p>}
        {topic && <small>重新采集主题 · {topic}</small>}
        <button type="button" className="secondary" onClick={onRegenerate} disabled={busy}>
          {capturing ? <LoaderCircle className="animate-spin" /> : <TrendingUp />}
          {topic ? '重新生成趋势' : '选择竞品关键词'}
        </button>
      </div>
    </section>
  )
}
