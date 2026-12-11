import { useEffect, useState } from 'react'
import type { AgentApi, ProductSheetStatus } from './api'
import { errorText } from './api'

type Props = {
  sheet: NonNullable<AgentApi['productSheet']>
  onEvent: AgentApi['onEvent']
  busy: boolean
  setBusy: (busy: boolean) => void
}

export function ProductSheetSettings({ sheet, onEvent, busy, setBusy }: Props) {
  const [status, setStatus] = useState<ProductSheetStatus>()
  const [reading, setReading] = useState(true)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    let live = true
    sheet.status().then(result => { if (live) setStatus(result) })
      .catch(e => { if (live) setError(errorText(e)) })
      .finally(() => { if (live) setReading(false) })
    return () => { live = false }
  }, [sheet])

  async function importSheet() {
    setBusy(true)
    setError('')
    setProgress('请选择 .xlsx 产品表…')
    const unsubscribe = onEvent(event => {
      if (event.type !== 'product-sheet-import') return
      if (event.stage === 'validating') setProgress('正在校验产品表…')
      if (event.stage === 'copying') setProgress('正在保存产品表…')
    })
    try {
      const result = await sheet.import()
      if (!('canceled' in result)) setStatus(result)
    } catch (e) {
      setError(errorText(e))
    } finally {
      unsubscribe()
      setProgress('')
      setBusy(false)
    }
  }

  return <section className="product-sheet-settings" aria-label="产品表">
    {reading && <p role="status">正在读取产品表…</p>}
    {status?.source === 'none' && <p>当前没有产品表。</p>}
    {status && status.source !== 'none' && <>
      <p>{status.source === 'imported' ? '当前使用已导入的产品表' : '当前使用默认路径的产品表'}</p>
      <dl>
        <dt>文件名</dt><dd>{status.sourceName || '未知'}</dd>
        {status.source === 'default' && <><dt>默认路径</dt><dd>{status.path}</dd></>}
        <dt>导入时间</dt><dd>{status.importedAt ? new Date(status.importedAt).toLocaleString('zh-CN') : status.source === 'default' ? '尚未导入' : '未记录'}</dd>
        <dt>产品行数</dt><dd>{status.rows ?? '未记录'}</dd>
      </dl>
    </>}
    {progress && <p role="status">{progress}</p>}
    {error && <p className="error" role="alert">{error}</p>}
    <footer><button className="primary" type="button" disabled={busy || reading} onClick={importSheet}>
      {status?.source === 'imported' ? '重新上传' : '导入产品表'}
    </button></footer>
  </section>
}
