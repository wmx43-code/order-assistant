import { useState } from 'react'
import { ClipboardCheck } from 'lucide-react'
import type { ReviewCandidate, ReviewChoices, ReviewLine, ReviewPackage, ReviewPick } from './api'
import type { ReviewState, Workbench } from './useWorkbench'

const statusLabel = { pending: '待你选', ready: '已就绪', planned: '预演完成', audited: '已审核', intercepted: '演练：已拦截，未提交', failed: '处理失败' }
const actionLabel = { keep: '保留', repair: '已修改', pair: '新配', choose: '待你选' }
const describePicks = (picks: ReviewPick[]) => picks.map(p => `${p.sku} × ${p.quantity}`).join('、') || '未配对'
function eligible(line: ReviewLine) {
  return line.candidates.filter((c): c is ReviewCandidate & ReviewPick =>
    c.variantOk !== false && !!c.sku && Number.isSafeInteger(c.quantity) && Number(c.quantity) > 0)
}
function OtherMatches({ line }: { line: ReviewLine }) {
  const selectable = new Set(eligible(line).map(c => c.sku))
  const others = line.inventoryMatches?.filter(c => !selectable.has(c.sku))
  if (!others?.length) return null
  return <details className="review-other"><summary>查看其余库存搜索结果（{others.length}）</summary>
    <ul>{others.map(c => <li key={c.sku}><Thumbnail src={c.image} alt="库存商品" /><div>
      <strong>{c.sku}</strong>{c.isCombo && '（组合）'} {c.name}
      <small>{[c.pieces != null && `${c.pieces} 件/组`, c.stock != null && `库存 ${c.stock}`,
        c.variantReason || (c.variantOk === false && '变体不符')].filter(Boolean).join(' · ')}</small>
    </div></li>)}</ul>
  </details>
}
function Thumbnail({ src, alt }: { src?: string; alt: string }) {
  if (!src) return null
  return <img src={src} alt={alt} loading="lazy" referrerPolicy="no-referrer" onError={e => { e.currentTarget.hidden = true }} />
}
function PackageRow({ pkg, state, w }: { pkg: ReviewPackage; state: ReviewState; w: Workbench }) {
  const [selected, select] = useState<Record<string, ReviewPick>>({})
  const card = state.card!
  const interactive = !!w.api.review && state.live && !state.cancelled
  const ready = interactive && !card.dryRun && pkg.status === 'ready'
  const waiting = pkg.status === 'pending' && interactive
  const pendingLines = pkg.lines.filter(line => line.action === 'choose')
  const choices: ReviewChoices = {}
  for (const line of pendingLines) {
    const pick = selected[line.lineId]
    if (pick && eligible(line).some(c => c.sku === pick.sku && c.quantity === pick.quantity)) {
      choices[line.lineId] = [pick]
    }
  }
  const canSubmit = pendingLines.length > 0 && Object.keys(choices).length === pendingLines.length
  return <section className="review-package" aria-label={`包裹 ${pkg.packageNumber || pkg.packageId}`}>
    <header>
      <label><input type="checkbox" aria-label={`审核包裹 ${pkg.packageNumber || pkg.packageId}`}
        disabled={!ready || state.submitting} checked={!!ready && !state.excluded?.includes(pkg.packageId)}
        onChange={e => w.toggleReviewPackages(card.cardId, [pkg.packageId], e.target.checked)} />
        <strong>{pkg.packageNumber || pkg.packageId}</strong></label>
      <span className="review-status" data-status={pkg.status}>{pkg.status === 'pending' && !pkg.lines.some(l => l.action === 'choose') ? '待人工核实' : statusLabel[pkg.status]}</span>
    </header>
    <small>{[pkg.orderId && `订单 ${pkg.orderId}`, pkg.country && `收件国家 ${pkg.country}`].filter(Boolean).join(' · ')}</small>
    {pkg.lines.length > 0 && <details open={pkg.status === 'pending'} className="review-details">
      <summary>商品与配对 · {pkg.lines.length} 行</summary>
      {pkg.lines.map(line => <div key={line.lineId} className="review-line">
      <div className="review-product"><Thumbnail src={line.image} alt="订单商品" />
        <div><strong>{line.title || line.platformSku || line.lineId}</strong>
          <small>平台 SKU {line.platformSku || '—'} · 数量 {line.quantity}</small>
          {!!line.attributes?.length && <small>{line.attributes.map(a => `${a.label} ${a.value}`).join(' · ')}</small>}
        </div></div>
      <p>{pkg.status !== 'ready' && pkg.status !== 'audited' && (line.action === 'repair' || line.action === 'pair')
        ? (line.action === 'repair' ? '拟修改' : '拟新配') : actionLabel[line.action]} · {line.action === 'repair' || line.action === 'pair'
        ? `${describePicks(line.current)} → ${describePicks(line.picks)}` : describePicks(line.action === 'choose' ? line.current : line.picks)}</p>
      <small>{[line.nameCh, line.nameEn].filter(Boolean).join(' / ')}{(line.nameCh || line.nameEn) && ' · '}
        单件申报 {pkg.unitValueUsd?.toFixed(2) ?? '—'} USD / {pkg.unitWeightG ?? '—'} g</small>
      {line.action === 'choose' && <fieldset className="review-choices" disabled={!waiting || state.submitting}>
        <legend>选择库存 SKU</legend>
        {line.reason && <p>{line.reason}</p>}
        {eligible(line).map(c => <label key={`${c.sku}/${c.quantity}`}>
          <input type="radio" name={`${card.cardId}/${pkg.packageId}/${line.lineId}`}
            checked={selected[line.lineId]?.sku === c.sku && selected[line.lineId]?.quantity === c.quantity}
            onChange={() => select(prev => ({ ...prev, [line.lineId]: { sku: c.sku, quantity: c.quantity } }))} />
          <Thumbnail src={c.image} alt="库存商品" /><span><strong>{c.sku}</strong>{c.isCombo && '（组合）'} · {c.quantity} 组
            <small>{[c.name, c.pieces != null && `${c.pieces} 件/组`, c.stock != null && `库存 ${c.stock}`].filter(Boolean).join(' · ')}</small>
          </span></label>)}
        {!eligible(line).length && <p>暂无符合条件的库存 SKU，此行需要人工核实。</p>}
        <OtherMatches line={line} />
      </fieldset>}
      </div>)}
    </details>}
    {pkg.warnings?.map(warning => <p key={warning} className="order-warning">{warning}</p>)}
    {pkg.error && <p role="alert" className="error">{pkg.error}</p>}
    {waiting && pendingLines.length > 0 && <button type="button" className="secondary" disabled={!canSubmit || state.submitting}
      onClick={() => void w.submitReview(card.cardId, { packageId: pkg.packageId, choices })}>{card.dryRun ? '预演所选配对' : '保存所选配对'}</button>}
  </section>
}
export function Review({ state, w }: { state: ReviewState; w: Workbench }) {
  const { card, progress } = state
  const packages = Object.entries(progress)
  const readyIds = card?.packages.filter(pkg => pkg.status === 'ready').map(pkg => pkg.packageId) || []
  const selected = readyIds.filter(id => !state.excluded?.includes(id))
  const actionable = state.live && w.api.review && !state.cancelled && card?.packages.some(pkg => pkg.status === 'ready' || pkg.status === 'pending')
  return <div className="review">
    {packages.length > 0 && <details className="tool-card" open={!card}>
      <summary className="tool-card-head">包裹处理进度 · {packages.length} 个包裹</summary>
      <dl className="tool-card-body">{packages.map(([id, steps]) => <div key={id}>
        <dt>{card?.packages.find(pkg => pkg.packageId === id)?.packageNumber || id}</dt><dd>{steps.join(' → ')}</dd>
      </div>)}</dl>
    </details>}
    {card && <section className="review-card" aria-label="待审核确认卡">
      <header className="review-heading"><ClipboardCheck /><div><h3>{card.dryRun ? '待审核预演' : '审核确认'}</h3>
        <small>{card.shop} · {card.packages.length} 个包裹</small></div></header>
      {actionable && !card.dryRun && readyIds.length > 0 && <div className="review-select-all">
        <button disabled={state.submitting || selected.length === readyIds.length}
          onClick={() => w.toggleReviewPackages(card.cardId, readyIds, true)}>全选</button>
        <button disabled={state.submitting || !selected.length}
          onClick={() => w.toggleReviewPackages(card.cardId, readyIds, false)}>取消全选</button>
      </div>}
      {card.packages.map(pkg => <PackageRow key={pkg.packageId} pkg={pkg} state={state} w={w} />)}
      {!card.packages.length && <p>这家店铺没有待审核包裹。</p>}
      {state.error && <p role="alert" className="error">{state.error}</p>}
      {actionable && <footer className="order-approval">
        {!card.dryRun && <button className="primary" disabled={!selected.length || state.submitting}
          onClick={() => void w.submitReview(card.cardId, { packageIds: selected })}>审核所选（{selected.length}）</button>}
        <button disabled={state.submitting} onClick={() => w.cancelReview(card.cardId)}>取消</button>
        {state.submitting && <small role="status">正在处理…</small>}
      </footer>}
      {state.cancelled && <small role="status">已取消本次确认</small>}
      {!state.live && <small>历史记录 · 如需继续，请在对话中重新处理待审核包裹。</small>}
    </section>}
  </div>
}
