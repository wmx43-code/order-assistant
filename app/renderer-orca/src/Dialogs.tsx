import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { Check, Search, X } from 'lucide-react'
import type { Workbench } from './useWorkbench'
import type { Manager, Shop, UpdateStatus } from './api'
import { assertSuccess, errorText, label } from './api'
import { IconButton } from './Shell'
import { DeclareSettingsForm } from './DeclareSettingsForm'
import { LogisticsSettingsForm } from './LogisticsSettingsForm'
import { ProductSheetSettings } from './ProductSheetSettings'

export type DialogKind =
  | 'new-manager'
  | 'manage-shops'
  | 'import'
  | 'settings'
  | 'rename'

export type DeleteTarget = { kind: '管家' | '店铺' | '对话'; id: string; name: string }

function Dialog({
  title,
  close,
  children,
}: {
  title: string
  close: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current
    el?.showModal()
    return () => el?.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className="dialog"
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      aria-label={title}
    >
      <header>
        <h2>{title}</h2>
        <IconButton label="关闭" onClick={close}>
          <X />
        </IconButton>
      </header>
      {children}
    </dialog>
  )
}
export function DeleteDialog({ target, w, close }: { target: DeleteTarget; w: Workbench; close: () => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const { kind, id, name } = target
  const remove = kind === '管家' ? w.api.managers?.remove : kind === '店铺' ? w.api.shops?.remove : w.api.deleteSession
  const explanations = {
    管家: '将删除这位管家的对话记录、事项和自动化。名下店铺将保留，并变为未分配。',
    店铺: '将移除本地店铺列表中的记录、订单快照和店铺对话，并解除管家分配。店小秘、Etsy 和 ADS 中的数据均会保留，以后可重新检测并导入。',
    对话: '将删除这段对话及其全部消息记录。',
  }
  async function confirm() {
    if (busy || !remove) return
    setBusy(true)
    setError('')
    try {
      assertSuccess(await remove(id))
      close()
      void w.refresh().catch(w.report)
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }
  return <Dialog title={`删除${kind}`} close={() => { if (!busy) close() }}>
    <p>确定删除「{name}」？</p>
    <p>{explanations[kind]}</p>
    {error && <p className="error" role="alert">{error}</p>}
    <footer>
      <button autoFocus className="secondary" disabled={busy} onClick={close}>取消</button>
      <button className="primary" disabled={busy || !remove} onClick={() => void confirm()}>确认删除{kind}</button>
    </footer>
  </Dialog>
}

export function EditDialog({
  kind,
  w,
  close,
  manager,
}: {
  kind: DialogKind
  w: Workbench
  close: () => void
  manager?: Manager
}) {
  const edit = kind === 'manage-shops',
    create = kind === 'new-manager',
    importing = kind === 'import',
    settings = kind === 'settings'
  const titles = {
    'new-manager': '新建管家',
    'manage-shops': '管理负责的店铺',
    import: '导入店铺',
    settings: '设置',
    rename: '重命名对话',
  }
  const [name, setName] = useState(kind === 'rename' ? w.active?.title || '' : ''),
    [ids, setIds] = useState<string[]>(edit ? manager?.managedShops || [] : [])
  const [detected, setDetected] = useState<Shop[]>([]),
    [env, setEnv] = useState(''),
    [loading, setLoading] = useState(importing),
    [error, setError] = useState('')
  const [settingsPage, setSettingsPage] = useState<'general' | 'declare' | 'productSheet' | 'logistics'>('general')
  const [mode, setMode] = useState(w.settings.permissions?.mode || 'ask')
  const [max, setMax] = useState(w.settings.maxSteps || 50),
    [dir, setDir] = useState(w.settings.workspaceDir || ''),
    [allow, setAllow] = useState((w.settings.permissions?.allow || []).join('\n')),
    [deny, setDeny] = useState((w.settings.permissions?.deny || []).join('\n'))
  const [update, setUpdate] = useState<UpdateStatus | null>(null)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  useEffect(() => {
    if (!settings || !w.api.updater) return
    let live = true
    void w.api.updater.status().then(s => { if (live) setUpdate(s) }).catch(() => {})
    return () => { live = false }
  }, [settings, w.api])
  useEffect(() => {
    let live = true
    if (importing && w.api.shops?.detect)
      void w.api.shops
        .detect()
        .then((res) => {
          if (live) {
            setDetected(res.shops || [])
            setEnv(res.shops?.[0]?.envId || '')
            setError((res.warnings || []).join(' · '))
          }
        })
        .catch((e) => live && setError(errorText(e)))
        .finally(() => live && setLoading(false))
    else setLoading(false)
    return () => {
      live = false
    }
  }, [importing, w.api])
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (loading) return
    setLoading(true)
    setError('')
    try {
      let selected = ''
      if (create) {
        const result = w.api.managers
          ? await w.api.managers.create({ title: name.trim(), managedShops: ids })
          : await w.api.createSession({ title: name.trim(), role: 'manager' })
        if ('ok' in result) assertSuccess(result)
        selected = result.id || ''
      } else if (edit && manager) assertSuccess(await w.api.managers?.setShops?.(manager.id, ids))
      else if (importing) {
        const detectedShop = detected.find((s) => s.envId === env)
        if (
          w.shops.some(
            (s) =>
              s.envId === env ||
              (s.shopName && s.shopName.toLowerCase() === detectedShop?.shopName?.toLowerCase()),
          )
        )
          throw Error('这家店铺已导入')
        assertSuccess(await w.api.shops?.detectAndImport?.(env))
      } else if (kind === 'rename') await w.api.renameSession?.(w.selected, name.trim())
      else if (settings) {
        const lines = (s: string) =>
          s
            .split('\n')
            .map((x) => x.trim())
            .filter(Boolean)
        w.setSettings(
          await w.api.saveSettings({
            maxSteps: max,
            workspaceDir: dir,
            permissions: {
              mode,
              allow: lines(allow),
              deny: lines(deny),
            },
          }),
        )
      }
      await w.refresh()
      if (selected) w.select(selected)
      close()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setLoading(false)
    }
  }
  return (
    <Dialog
      title={titles[kind]}
      close={() => {
        if (!loading) close()
      }}
    >
      {settings && (w.api.declareSettings || w.api.productSheet || w.api.logisticsSettings) && <>
        <div className="settings-sections" role="group" aria-label="设置分类">
          <button type="button" aria-pressed={settingsPage === 'general'} disabled={loading} onClick={() => setSettingsPage('general')}>通用</button>
          {w.api.declareSettings && <button type="button" aria-pressed={settingsPage === 'declare'} disabled={loading} onClick={() => setSettingsPage('declare')}>报关参数</button>}
          {w.api.productSheet && <button type="button" aria-pressed={settingsPage === 'productSheet'} disabled={loading} onClick={() => setSettingsPage('productSheet')}>产品表</button>}
          {w.api.logisticsSettings && <button type="button" aria-pressed={settingsPage === 'logistics'} disabled={loading} onClick={() => setSettingsPage('logistics')}>物流方式</button>}
        </div>
        {w.api.declareSettings && <div hidden={settingsPage !== 'declare'}><DeclareSettingsForm api={w.api.declareSettings} /></div>}
        {w.api.logisticsSettings && <div hidden={settingsPage !== 'logistics'}><LogisticsSettingsForm api={w.api.logisticsSettings} /></div>}
        {settingsPage === 'productSheet' && w.api.productSheet && <ProductSheetSettings
          sheet={w.api.productSheet} onEvent={w.api.onEvent} busy={loading} setBusy={setLoading} />}
      </>}
      <form onSubmit={submit} hidden={settings && settingsPage !== 'general'}>
        {(create || kind === 'rename') && (
          <label>
            名称
            <input
              autoFocus
              required
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={create ? '例如：发货管家' : '对话名称'}
            />
          </label>
        )}
        {(create || edit) && (
          <fieldset>
            <legend>负责的店铺</legend>
            {!w.shops.length && <p>尚未导入店铺</p>}
            {w.shops.map((s) => {
              const owner = w.managers.find((m) => m.managedShops.includes(s.envId))
              const taken = Boolean(owner && owner.id !== (edit ? manager?.id : undefined))
              return (
                <label className="check-row" key={s.envId}>
                  <input
                    type="checkbox"
                    disabled={taken || !w.api.managers}
                    checked={ids.includes(s.envId)}
                    onChange={(e) =>
                      setIds((old) =>
                        e.target.checked ? [...old, s.envId] : old.filter((id) => id !== s.envId),
                      )
                    }
                  />
                  <span>
                    {label(s)}
                    <small>{owner?.title || s.shopName || s.envId}</small>
                  </span>
                </label>
              )
            })}
          </fieldset>
        )}
        {importing && (
          <label>
            AdsPower 环境{loading && <p>正在检测环境…</p>}
            {w.api.shops?.detect ? (
              <select value={env} onChange={(e) => setEnv(e.target.value)}>
                {!detected.length && <option value="">没有检测到可导入的环境</option>}
                {detected.map((s) => (
                  <option key={s.envId} value={s.envId}>
                    {label(s)} · {s.envId}
                    {w.shops.some((r) => r.envId === s.envId) ? '（已导入）' : ''}
                  </option>
                ))}
              </select>
            ) : (
              <input value={env} onChange={(e) => setEnv(e.target.value)} placeholder="环境 ID" />
            )}
          </label>
        )}
        {settings && (
          <>
            <label>
              每轮最大步数
              <input
                type="number"
                min={1}
                required
                value={max}
                onChange={(e) => setMax(Number(e.target.value))}
              />
            </label>
            <label>
              工作区路径
              <input value={dir} onChange={(e) => setDir(e.target.value)} />
            </label>
            <div className="actions">
              {w.api.chooseWorkspaceDir && (
                <button
                  type="button"
                  onClick={() =>
                    void w.api
                      .chooseWorkspaceDir?.()
                      .then(async (path) => {
                        if (path) {
                          setDir(path)
                          w.setSettings(await w.api.getSettings())
                        }
                      })
                      .catch(w.report)
                  }
                >
                  选择文件夹
                </button>
              )}
              {w.api.revealWorkspacePath && (
                <button
                  type="button"
                  onClick={() => void w.api.revealWorkspacePath?.('').catch(w.report)}
                >
                  打开位置
                </button>
              )}
            </div>
            <label>
              权限模式
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value === 'acceptEdits' ? 'acceptEdits' : 'ask')}
              >
                <option value="ask">请求批准</option>
                <option value="acceptEdits">接受工作区文件编辑</option>
              </select>
            </label>
            <details>
              <summary>已检测到的 CLI</summary>
              {w.status.clis?.map((c, i) => (
                <p key={i}>
                  {c.name || c.label} · {c.available ? '可用' : c.reason || '不可用'}
                  {c.path && <small>{c.path}</small>}
                </p>
              ))}
              {w.api.rescanClis && (
                <button
                  type="button"
                  onClick={() =>
                    void w.api
                      .rescanClis?.()
                      .then(() => Promise.all([w.refreshModels(), w.refreshStatus()]))
                      .catch(w.report)
                  }
                >
                  重新检测 CLI
                </button>
              )}
            </details>
            <label>
              允许规则（每行一条）
              <textarea value={allow} onChange={(e) => setAllow(e.target.value)} />
            </label>
            <label>
              拒绝规则（每行一条）
              <textarea value={deny} onChange={(e) => setDeny(e.target.value)} />
            </label>
            {w.api.updater && (
              <fieldset>
                <legend>版本与更新</legend>
                <p>
                  当前版本：{update?.currentVersion ? `v${update.currentVersion}` : '读取中…'}
                  {update?.hasUpdate && update.latestVersion ? ` · 发现新版本 v${update.latestVersion}` : update?.checkedAt && !update.error ? ' · 已是最新' : ''}
                </p>
                {update?.error && <p className="error">{update.error}</p>}
                {update?.hasUpdate && update.notes && <p><small>{update.notes.slice(0, 240)}</small></p>}
                <div className="actions">
                  <button
                    type="button"
                    disabled={checkingUpdate}
                    onClick={() => {
                      setCheckingUpdate(true)
                      void w.api.updater?.check()
                        .then(setUpdate)
                        .catch(w.report)
                        .finally(() => setCheckingUpdate(false))
                    }}
                  >
                    {checkingUpdate ? '检查中…' : '检查更新'}
                  </button>
                  {update?.hasUpdate && (
                    <button
                      type="button"
                      onClick={() => void w.api.updater?.openDownload('asset').catch(w.report)}
                    >
                      下载新版本
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void w.api.updater?.openDownload('release').catch(w.report)}
                  >
                    查看发布页
                  </button>
                </div>
              </fieldset>
            )}
          </>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <footer>
          <button type="button" className="secondary" onClick={close} disabled={loading}>
            取消
          </button>
          <button
            className="primary"
            disabled={
              loading || ((create || kind === 'rename') && !name.trim()) || (importing && !env)
            }
          >
            {importing ? <Search /> : <Check />}
            {importing ? '检测并导入' : create ? '创建管家' : '保存'}
          </button>
        </footer>
      </form>
    </Dialog>
  )
}
