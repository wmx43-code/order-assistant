import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { Check, Search, X } from 'lucide-react'
import type { Workbench } from './useWorkbench'
import type { Manager, Shop, UpdateStatus } from './api'
import { assertShopImported, assertSuccess, errorText, label, preferredShop, shopAlreadyImported } from './api'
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

export type DeleteTarget = { kind: '管家' | '店铺' | '对话' | '任务子智能体' | '买家子智能体'; id: string; name: string }

function Dialog({
  title,
  close,
  wide,
  children,
}: {
  title: string
  close: () => void
  wide?: boolean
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
      className={wide ? 'dialog dialog-wide' : 'dialog'}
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
    任务子智能体: '将删除这个任务子智能体及其对话记录，不会影响店铺发货员和其他任务。',
    买家子智能体: '将移除这个买家子智能体会话窗口，不会影响店铺客服；已导入本地的完整聊天归档和翻译会继续保留，随时可重新打开。',
  }
  async function confirm() {
    if (busy || !remove) return
    setBusy(true)
    setError('')
    const fallbackParentId =
      (kind === '任务子智能体' || kind === '买家子智能体') && w.selected === id
        ? w.sessions.find((s) => s.id === id)?.taskParentId || undefined
        : undefined
    try {
      assertSuccess(await remove(id))
      close()
      await w.refresh().catch(w.report)
      if (fallbackParentId) w.select(fallbackParentId)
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

// Keep the same operation if the settings dialog is closed and reopened during signing.
type SigningResult = { message: string; failed?: boolean }
let pendingMacBuild: Promise<SigningResult> | null = null

function MacSigning({ build, installing }: { build: () => Promise<{ cancelled: boolean }>; installing: boolean }) {
  const [task, setTask] = useState(() => pendingMacBuild)
  const [result, setResult] = useState<SigningResult>()
  useEffect(() => {
    if (!task) return
    let live = true
    void task.then(next => {
      if (!live) return
      setResult(next)
      setTask(null)
    })
    return () => { live = false }
  }, [task])

  function start() {
    if (pendingMacBuild || task || installing) return
    pendingMacBuild = Promise.resolve().then(() => build())
      .then(({ cancelled }) => ({
        message: cancelled ? '已取消授权，未创建副本。' : '已完成本机签名和验证。请退出当前应用，再打开访达中选中的新副本。',
      }))
      .catch(error => ({ failed: true, message: '配置本机签名失败。' + errorText(error) }))
      .finally(() => { pendingMacBuild = null })
    setTask(pendingMacBuild)
  }
  return (
    <>
      <p id="mac-signing-info"><small>
        允许后将离线复制当前应用，为新副本签名并验签。无需 Node.js、npm 或管理员权限。原应用保持不变，新副本未经 Apple 公证。
      </small></p>
      <div className="actions">
        <button type="button" aria-describedby="mac-signing-info" disabled={!!task || installing} onClick={start}>
          {task ? '正在配置本机签名…' : '配置本机签名'}
        </button>
        {task ? <small role="status">请在 Mac 弹窗中确认，签名验证完成后会在访达中显示新副本。</small>
          : result && <small role={result.failed ? 'alert' : 'status'} className={result.failed ? 'error' : undefined}>{result.message}</small>}
      </div>
    </>
  )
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
    [scan, setScan] = useState(0),
    [scanning, setScanning] = useState(importing),
    [warnings, setWarnings] = useState(''),
    [loading, setLoading] = useState(importing),
    [error, setError] = useState('')
  const target = detected.find(s => s.envId === env)
  const imported = !!target && shopAlreadyImported(target, w.shops)
  const openOrdersPage = target?.needsOrdersTab === true
  const canImport = !!env.trim() && !imported && (target?.readable !== false || openOrdersPage)
  const [settingsPage, setSettingsPage] = useState<'general' | 'declare' | 'productSheet' | 'logistics'>('general')
  const [mode, setMode] = useState(w.settings.permissions?.mode || 'ask')
  const [max, setMax] = useState(w.settings.maxSteps || 50),
    [dir, setDir] = useState(w.settings.workspaceDir || ''),
    [allow, setAllow] = useState((w.settings.permissions?.allow || []).join('\n')),
    [deny, setDeny] = useState((w.settings.permissions?.deny || []).join('\n'))
  const availableCliIds = (w.status.clis || []).filter((c) => c.available && c.id).map((c) => c.id as string)
  const [allowedClis, setAllowedClis] = useState<string[]>(() =>
    Array.isArray(w.settings.allowedClis) && w.settings.allowedClis.length
      ? w.settings.allowedClis
      : availableCliIds,
  )
  const [cliTouched, setCliTouched] = useState(false)
  useEffect(() => {
    if (!settings || cliTouched) return
    if (Array.isArray(w.settings.allowedClis) && w.settings.allowedClis.length) {
      setAllowedClis(w.settings.allowedClis)
    } else if (availableCliIds.length) {
      setAllowedClis(availableCliIds)
    }
  }, [settings, w.settings.allowedClis, w.status.clis, cliTouched])
  const [update, setUpdate] = useState<UpdateStatus | null>(null)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  useEffect(() => {
    if (!settings || !w.api.updater) return
    let live = true
    void w.api.updater.status().then(s => { if (live) setUpdate(s) }).catch(() => {})
    const off = w.api.onEvent(e => {
      if (!live) return
      if ((e.type === 'update-status' || e.type === 'update-available') && e.update) {
        setUpdate(e.update)
      }
    })
    return () => {
      live = false
      off()
    }
  }, [settings, w.api])
  useEffect(() => {
    let live = true
    if (importing && w.api.shops?.detect) {
      setScanning(true)
      setLoading(true)
      setWarnings('')
      setError('')
      void w.api.shops
        .detect()
        .then((res) => {
          if (live) {
            const rows = res.shops || []
            setDetected(rows)
            setEnv(previous => preferredShop(rows, w.shops, previous)?.envId || '')
            setWarnings((res.warnings || []).join(' · '))
          }
        })
        .catch((e) => {
          if (!live) return
          setDetected([])
          setEnv('')
          setError(errorText(e))
        })
        .finally(() => {
          if (live) { setScanning(false); setLoading(false) }
        })
    } else { setScanning(false); setLoading(false) }
    return () => {
      live = false
    }
  }, [importing, w.api, scan])
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (loading || (importing && !canImport)) return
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
        if (!w.api.shops?.detectAndImport) throw Error('店铺导入功能未就绪，请重启应用后再试')
        if (shopAlreadyImported(target || { envId: env }, w.shops)) throw Error('这家店铺已导入')
        assertShopImported(await w.api.shops.detectAndImport(env, openOrdersPage), env)
      } else if (kind === 'rename') await w.api.renameSession?.(w.selected, name.trim())
      else if (settings) {
        const lines = (s: string) =>
          s
            .split('\n')
            .map((x) => x.trim())
            .filter(Boolean)
        const selectedAvailable = allowedClis.filter((id) => availableCliIds.includes(id))
        if (availableCliIds.length > 0 && selectedAvailable.length === 0) {
          throw Error('请至少勾选 1 个可用的 CLI')
        }
        const nextAllowedClis =
          !cliTouched && !w.settings.allowedClis
            ? null
            : selectedAvailable.length === availableCliIds.length && allowedClis.length === availableCliIds.length
              ? null
              : allowedClis
        w.setSettings(
          await w.api.saveSettings({
            maxSteps: max,
            workspaceDir: dir,
            allowedClis: nextAllowedClis,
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
      wide={settings}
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
          <>
            <label>
              AdsPower 环境
              {w.api.shops?.detect ? (
                <select disabled={loading} value={env} onChange={(e) => { setEnv(e.target.value); setError('') }}>
                  {!detected.length && <option value="">{scanning ? '正在检测环境…' : '没有检测到可导入的环境'}</option>}
                  {detected.map((s) => (
                    <option key={s.envId} value={s.envId}>
                      {label(s)}{label(s) !== s.envId && ' · ' + s.envId}
                      {shopAlreadyImported(s, w.shops) ? '（已导入）' : s.needsOrdersTab ? '（待打开订单页）' : s.readable === false ? '（不可读取）' : ''}
                    </option>
                  ))}
                </select>
              ) : (
                <input disabled={loading} value={env} onChange={(e) => setEnv(e.target.value)} placeholder="环境 ID" />
              )}
            </label>
            {w.api.shops?.detect && <div className="actions">
              <button type="button" disabled={loading} onClick={() => setScan(n => n + 1)}>
                {scanning ? '检测中…' : '重新检测'}
              </button>
              {target && !scanning && <small role="status">
                {imported ? '已导入，可在店铺列表刷新' : target.readable ? '店铺可读取' : openOrdersPage ? '尚未打开订单页' : '尚未识别店铺'}
              </small>}
            </div>}
            {!scanning && target?.error && !openOrdersPage && <small className="error">{target.error}</small>}
            {!scanning && openOrdersPage && !imported && <small>
              点击导入后，将在所选 AdsPower 环境中新开 Etsy 订单页。如需登录或验证，请手动完成后重新检测。
            </small>}
            {warnings && warnings !== target?.error && !(target?.error && warnings.startsWith('没有检测到可读取')) && <small>{warnings}</small>}
          </>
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
            <fieldset>
              <legend>允许并行调用的 CLI</legend>
              <p><small>批量处理时仅会调度下方勾选的可用 CLI（单批最多并行 5 单）；未勾选的 CLI 不会被自动调用。</small></p>
              {!w.status.clis?.length && <p><small>尚未检测到本机 CLI</small></p>}
              {w.status.clis?.map((c, i) => {
                const cid = c.id || c.name || String(i)
                const checked = allowedClis.includes(cid)
                return (
                  <label className="check-row" key={cid}>
                    <input
                      type="checkbox"
                      disabled={!c.available || !c.id}
                      checked={Boolean(c.available && checked)}
                      onChange={(e) => {
                        if (!c.id) return
                        setCliTouched(true)
                        setAllowedClis((old) =>
                          e.target.checked
                            ? [...new Set([...old, c.id as string])]
                            : old.filter((id) => id !== c.id),
                        )
                      }}
                    />
                    <span>
                      {c.name || c.label || cid} · {c.available ? '可用' : c.reason || '不可用'}
                      {c.path && <small>{c.path}</small>}
                    </span>
                  </label>
                )
              })}
              <div className="actions">
                {availableCliIds.length > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      setCliTouched(true)
                      setAllowedClis(availableCliIds)
                    }}
                  >
                    全选可用
                  </button>
                )}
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
              </div>
            </fieldset>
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
                  {update?.hasUpdate && update.latestVersion
                    ? update.stage === 'ready'
                      ? ` · v${update.latestVersion} 已下载就绪${update.verified ? '（校验通过）' : ''}`
                      : update.stage === 'downloading'
                        ? ` · 正在下载 v${update.latestVersion}…`
                        : update.stage === 'verifying'
                          ? ` · 正在校验 v${update.latestVersion}…`
                          : update.stage === 'installing'
                            ? ` · 正在启动安装并重启…`
                            : ` · 发现新版本 v${update.latestVersion}`
                    : update?.checkedAt && !update.error
                      ? ' · 已是最新'
                      : ''}
                </p>
                {update?.error && <p className="error">{update.error}</p>}
                {(update?.stage === 'downloading' || update?.stage === 'verifying') && (
                  <div className="update-progress">
                    <div className="update-progress-track">
                      <div
                        className="update-progress-fill"
                        style={{ width: `${Math.max(2, Math.min(100, update.percent || 0))}%` }}
                      />
                    </div>
                    <small>
                      {update.stage === 'verifying'
                        ? '正在校验安装包完整性…'
                        : `${update.percent || 0}%${update.totalBytes ? ` · ${(Number(update.downloadedBytes || 0) / 1048576).toFixed(1)} MB / ${(update.totalBytes / 1048576).toFixed(1)} MB` : ''}${update.speedBps ? ` · ${(update.speedBps / 1048576).toFixed(2)} MB/s` : ''}`}
                    </small>
                  </div>
                )}
                {update?.hasUpdate && update.notes && <p><small>{update.notes.slice(0, 240)}</small></p>}
                <div className="actions">
                  <button
                    type="button"
                    disabled={checkingUpdate || update?.stage === 'downloading' || update?.stage === 'verifying' || update?.stage === 'installing'}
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
                  {update?.hasUpdate && update.stage === 'ready' && w.api.updater.install && (
                    <button
                      type="button"
                      className="primary"
                      onClick={() => void w.api.updater?.install?.().catch(w.report)}
                    >
                      立即重启安装 v{update.latestVersion}
                    </button>
                  )}
                  {update?.hasUpdate && (update.stage === 'downloading' || update.stage === 'verifying') && w.api.updater.cancelDownload && (
                    <button
                      type="button"
                      disabled={update.stage === 'verifying'}
                      onClick={() => void w.api.updater?.cancelDownload?.().then(setUpdate).catch(w.report)}
                    >
                      取消下载
                    </button>
                  )}
                  {update?.hasUpdate && update.stage !== 'downloading' && update.stage !== 'verifying' && update.stage !== 'ready' && update.stage !== 'installing' && (
                    <button
                      type="button"
                      className="primary"
                      onClick={() => {
                        if (w.api.updater?.download) {
                          void w.api.updater.download().then(setUpdate).catch(w.report)
                        } else {
                          void w.api.updater?.openDownload('asset').catch(w.report)
                        }
                      }}
                    >
                      应用内更新 v{update.latestVersion}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void w.api.updater?.openDownload('release').catch(w.report)}
                  >
                    查看发布页
                  </button>
                </div>
                {w.api.updater.buildLocalMac && (
                  <MacSigning build={w.api.updater.buildLocalMac} installing={update?.stage === 'installing'} />
                )}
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
              loading || ((create || kind === 'rename') && !name.trim()) || (importing && !canImport)
            }
          >
            {importing ? <Search /> : <Check />}
            {importing ? (loading && !scanning ? '正在导入…' : openOrdersPage ? '打开订单页并导入' : '检测并导入') : create ? '创建管家' : '保存'}
          </button>
        </footer>
      </form>
    </Dialog>
  )
}
