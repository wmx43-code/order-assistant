import { useCallback, useEffect, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  FolderSearch,
  KeyRound,
  LogIn,
  Plug,
  Plus,
  RefreshCw,
  Server,
  Terminal,
  Trash2,
  Zap,
} from 'lucide-react'
import type { Workbench } from './useWorkbench'
import type { ApiPreset, ApiProviderConfig, CliCatalogEntry, ConnectorsSnapshot } from './api'
import { errorText } from './api'
import { IconButton } from './Shell'
import { environment } from './Panels'

const SUBTLE_BTN = 'inline-flex items-center gap-1 rounded-md border border-line bg-background px-2 py-1 text-[11px] text-foreground transition-colors hover:bg-sidebar disabled:opacity-50'
const PRIMARY_BTN = 'primary inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px]'

type ApiFormState = {
  id?: string
  name: string
  protocol: 'openai' | 'anthropic'
  baseUrl: string
  apiKey: string
  modelsText: string
  enabled: boolean
  supportsVision: boolean
  hasExistingKey: boolean
  apiKeyMasked: string
}

function emptyApiForm(): ApiFormState {
  return {
    name: '',
    protocol: 'openai',
    baseUrl: '',
    apiKey: '',
    modelsText: '',
    enabled: true,
    supportsVision: true,
    hasExistingKey: false,
    apiKeyMasked: '',
  }
}

export function ConnectorsPanel({ w }: { w: Workbench }) {
  const [section, setSection] = useState<'clis' | 'api'>('clis')
  const [data, setData] = useState<ConnectorsSnapshot | null>(null)
  const [expandedCli, setExpandedCli] = useState('')
  const [pathDrafts, setPathDrafts] = useState<Record<string, string>>({})
  const [showUninstalled, setShowUninstalled] = useState(true)
  const [editingApi, setEditingApi] = useState<ApiFormState | null>(null)
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(async (refresh = false) => {
    if (!w.api.connectors) return
    setBusy(refresh ? 'rescan' : 'load')
    setError('')
    try {
      const snap = await w.api.connectors.get(refresh)
      setData(snap)
      setPathDrafts(prev => {
        const next = { ...prev }
        for (const [id, ov] of Object.entries(snap.cliOverrides || {})) {
          next[id] = ov?.customPath || ''
        }
        return next
      })
      if (refresh) {
        await Promise.all([w.refreshStatus(), w.refreshModels()])
        setNotice('已重新检测本机 CLI 与 API 模型')
      }
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy('')
    }
  }, [w])

  useEffect(() => {
    void load(false)
  }, [load])

  const detectedClis = (data?.clis || w.status.clis || []).filter(c => c.kind !== 'api')
  const detectedById = new Map(detectedClis.map(c => [String(c.id || ''), c]))
  const catalog: CliCatalogEntry[] = data?.catalog || []
  const catalogIds = new Set(catalog.map(c => c.id))
  const extraDetected = detectedClis.filter(c => c.id && !catalogIds.has(c.id))

  const availablePoolIds = (data?.clis || w.status.clis || [])
    .filter(c => c.available && c.id)
    .map(c => c.id as string)
  const allowedSet = new Set(
    Array.isArray(w.settings.allowedClis) && w.settings.allowedClis.length
      ? w.settings.allowedClis
      : availablePoolIds,
  )

  async function toggleAllowedCli(id: string, checked: boolean) {
    if (busy) return
    const next = checked
      ? [...new Set([...allowedSet, id])]
      : [...allowedSet].filter(x => x !== id)
    if (availablePoolIds.length > 0 && next.filter(x => availablePoolIds.includes(x)).length === 0) {
      setError('至少保留 1 个允许并行调用的可用模型')
      return
    }
    setBusy(`allow:${id}`)
    setError('')
    try {
      const saved = await w.api.saveSettings({
        ...w.settings,
        allowedClis: next.length === availablePoolIds.length && availablePoolIds.every(x => next.includes(x)) ? null : next,
      })
      w.setSettings(saved)
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy('')
    }
  }

  async function runCliAction(id: string, kind: 'install' | 'login' | 'docs' | 'pick' | 'savePath' | 'clearPath') {
    if (!w.api.connectors || busy) return
    setBusy(`${kind}:${id}`)
    setError('')
    setNotice('')
    try {
      if (kind === 'install') {
        const res = await w.api.connectors.installCli(id)
        setNotice(res.message || '已在终端打开安装命令，完成后请点「重新检测」')
      } else if (kind === 'login') {
        const res = await w.api.connectors.loginCli(id)
        setNotice(res.message || '已在终端打开登录命令，完成后请点「重新检测」')
      } else if (kind === 'docs') {
        await w.api.connectors.openCliDocs(id)
      } else if (kind === 'pick') {
        const res = await w.api.connectors.pickCliPath(id)
        if (!res.canceled) {
          setData(res)
          setPathDrafts(prev => ({ ...prev, [id]: res.cliOverrides?.[id]?.customPath || '' }))
          await Promise.all([w.refreshStatus(), w.refreshModels()])
          setNotice('已绑定自定义 CLI 路径并重新检测')
        }
      } else if (kind === 'savePath' || kind === 'clearPath') {
        const customPath = kind === 'clearPath' ? '' : (pathDrafts[id] || '').trim()
        const res = await w.api.connectors.saveCliConfig({ id, customPath })
        setData(res)
        setPathDrafts(prev => ({ ...prev, [id]: customPath }))
        await Promise.all([w.refreshStatus(), w.refreshModels()])
        setNotice(kind === 'clearPath' ? '已恢复自动检测路径' : '已保存 CLI 路径并重新检测')
      }
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy('')
    }
  }

  function applyPreset(preset: ApiPreset) {
    setEditingApi({
      name: preset.id === 'custom' ? '' : preset.name,
      protocol: preset.protocol,
      baseUrl: preset.baseUrl,
      apiKey: '',
      modelsText: preset.defaultModels.join('\n'),
      enabled: true,
      supportsVision: preset.supportsVision,
      hasExistingKey: false,
      apiKeyMasked: '',
    })
  }

  function startEditProvider(p: ApiProviderConfig) {
    setEditingApi({
      id: p.id,
      name: p.name,
      protocol: p.protocol,
      baseUrl: p.baseUrl,
      apiKey: '',
      modelsText: p.models.join('\n'),
      enabled: p.enabled,
      supportsVision: p.supportsVision,
      hasExistingKey: p.hasApiKey,
      apiKeyMasked: p.apiKeyMasked,
    })
  }

  async function testApi(form: ApiFormState) {
    if (!w.api.connectors || busy) return
    setBusy('test-api')
    setError('')
    setNotice('')
    try {
      const res = await w.api.connectors.testApiProvider({
        id: form.id,
        protocol: form.protocol,
        baseUrl: form.baseUrl,
        apiKey: form.apiKey || undefined,
      })
      if (!res.ok) {
        setError(res.message)
      } else {
        setNotice(res.message)
        if (res.models.length && !form.modelsText.trim()) {
          setEditingApi(prev => prev ? { ...prev, modelsText: res.models.slice(0, 12).join('\n') } : prev)
        } else if (res.models.length) {
          setEditingApi(prev => prev ? { ...prev, modelsText: [...new Set([...prev.modelsText.split(/[\n,，]+/).map(s => s.trim()).filter(Boolean), ...res.models.slice(0, 10)])].join('\n') } : prev)
        }
      }
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy('')
    }
  }

  async function submitApi() {
    if (!w.api.connectors || !editingApi || busy) return
    setBusy('save-api')
    setError('')
    setNotice('')
    try {
      const res = await w.api.connectors.saveApiProvider({
        id: editingApi.id,
        name: editingApi.name,
        protocol: editingApi.protocol,
        baseUrl: editingApi.baseUrl,
        apiKey: editingApi.apiKey || undefined,
        models: editingApi.modelsText,
        enabled: editingApi.enabled,
        supportsVision: editingApi.supportsVision,
      })
      setData(res)
      setEditingApi(null)
      await Promise.all([w.refreshStatus(), w.refreshModels()])
      setNotice('已保存 API 接入，模型已立即可选')
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy('')
    }
  }

  async function toggleApiEnabled(p: ApiProviderConfig) {
    if (!w.api.connectors || busy) return
    setBusy(`toggle-api:${p.id}`)
    setError('')
    try {
      const res = await w.api.connectors.saveApiProvider({
        id: p.id,
        name: p.name,
        protocol: p.protocol,
        baseUrl: p.baseUrl,
        models: p.models,
        enabled: !p.enabled,
        supportsVision: p.supportsVision,
      })
      setData(res)
      await Promise.all([w.refreshStatus(), w.refreshModels()])
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy('')
    }
  }

  async function removeApi(id: string) {
    if (!w.api.connectors || busy) return
    setBusy(`del-api:${id}`)
    setError('')
    setNotice('')
    try {
      const res = await w.api.connectors.deleteApiProvider(id)
      setData(res)
      await Promise.all([w.refreshStatus(), w.refreshModels()])
      setNotice('已删除 API 配置')
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy('')
    }
  }

  const installedItems = [
    ...catalog.filter(item => Boolean(detectedById.get(item.id)?.path)),
    ...extraDetected.map(c => ({
      id: c.id!,
      name: c.name || c.id!,
      vendor: 'Local',
      description: c.reason || '本机已检测到的 CLI',
      installCmd: '',
      loginCmd: '',
      docsUrl: '',
    })),
  ]
  const uninstalledItems = catalog.filter(item => !detectedById.get(item.id)?.path)
  const apiProviders = data?.apiProviders || []
  const presets = data?.presets || []

  return (
    <div className="panel-scroll orders">
      <h2 className="panel-heading">
        <Plug />
        连接器
        <IconButton label="重新检测 CLI 与环境" disabled={!!busy} onClick={() => void load(true)}>
          <RefreshCw className={busy === 'rescan' ? 'animate-spin' : ''} />
        </IconButton>
      </h2>

      {/* 外部环境状态总览 */}
      <div className="mb-2.5 grid gap-1 rounded-lg border border-line bg-background p-2">
        {environment(w.status).map(s => (
          <div key={s.label} className="flex items-center gap-2 py-0.5 text-xs">
            <i className={`dot ${s.ok ? 'green' : 'muted'}`} />
            <span className="font-medium text-foreground">{s.label}</span>
            <span className="ml-auto truncate text-[11px] text-muted">{s.detail}</span>
          </div>
        ))}
      </div>

      {error && <p className="error text-xs" role="alert">{error}</p>}
      {notice && <p role="status" className="mb-2 text-[11px] text-muted">{notice}</p>}

      {/* 切换：本机 CLI vs 自定义 API */}
      <div className="mb-3 flex gap-1.5" role="tablist" aria-label="连接器分类">
        <button
          type="button"
          role="tab"
          aria-selected={section === 'clis'}
          className={section === 'clis' ? PRIMARY_BTN : SUBTLE_BTN}
          onClick={() => setSection('clis')}
        >
          <Terminal className="h-3.5 w-3.5" />
          模型 CLI ({installedItems.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={section === 'api'}
          className={section === 'api' ? PRIMARY_BTN : SUBTLE_BTN}
          onClick={() => setSection('api')}
        >
          <KeyRound className="h-3.5 w-3.5" />
          API 接入 ({apiProviders.length})
        </button>
      </div>

      {section === 'clis' && (
        <div className="grid gap-2.5">
          {/* 已检测到的 CLI */}
          <div className="grid gap-2">
            <div className="text-[11px] font-medium text-muted">已安装 / 已检测 ({installedItems.length})</div>
            {!installedItems.length && (
              <p className="empty-small">尚未检测到本机 CLI，可在下方一键安装或切到「API 接入」直接配置模型 API。</p>
            )}
            {installedItems.map(item => {
              const info = detectedById.get(item.id)
              const open = expandedCli === item.id
              const customPath = data?.cliOverrides?.[item.id]?.customPath || ''
              const models = info?.models || []
              const available = Boolean(info?.available)
              return (
                <div key={item.id} className="grid gap-1.5 rounded-lg border border-line bg-background p-2.5 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <i className={`dot ${available ? 'green' : 'amber'}`} />
                        <strong className="text-foreground">{item.name}</strong>
                        <span className="rounded border border-line bg-sidebar px-1 py-0.5 text-[10px] text-muted">{item.vendor}</span>
                        {info?.version && <span className="text-[10px] text-muted">v{info.version}</span>}
                      </div>
                      <div className="mt-0.5 text-[11px] text-muted">
                        {available
                          ? `可用 · ${models.length} 个模型`
                          : info?.reason || '需要登录或检查配置'}
                      </div>
                    </div>
                    <button
                      type="button"
                      className={SUBTLE_BTN}
                      onClick={() => setExpandedCli(open ? '' : item.id)}
                    >
                      {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                      配置
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {available && (
                      <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-line bg-sidebar/50 px-1.5 py-0.5 text-[11px]">
                        <input
                          type="checkbox"
                          disabled={!!busy}
                          checked={allowedSet.has(item.id)}
                          onChange={e => void toggleAllowedCli(item.id, e.target.checked)}
                        />
                        <span>允许并行调用</span>
                      </label>
                    )}
                    {item.loginCmd && (
                      <button type="button" className={SUBTLE_BTN} disabled={!!busy} onClick={() => void runCliAction(item.id, 'login')}>
                        <LogIn className="h-3 w-3" />终端登录
                      </button>
                    )}
                    {item.docsUrl && (
                      <button type="button" className={SUBTLE_BTN} disabled={!!busy} onClick={() => void runCliAction(item.id, 'docs')}>
                        <ExternalLink className="h-3 w-3" />官网
                      </button>
                    )}
                  </div>

                  {open && (
                    <div className="mt-1 grid gap-2 border-t border-line/70 pt-2 text-[11px]">
                      <p className="text-muted">{item.description}</p>
                      {info?.path && (
                        <div className="break-all text-[10px] text-muted">当前路径：{info.path}</div>
                      )}
                      {models.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {models.slice(0, 10).map(m => (
                            <span key={m.id} className="rounded border border-line bg-sidebar px-1.5 py-0.5 text-[10px] text-foreground">
                              {m.label || m.id}
                            </span>
                          ))}
                          {models.length > 10 && <span className="text-[10px] text-muted">+{models.length - 10}</span>}
                        </div>
                      )}
                      <div className="grid gap-1">
                        <span className="text-muted">自定义可执行文件路径（可选）</span>
                        <input
                          value={pathDrafts[item.id] ?? customPath}
                          placeholder="留空则自动从系统 PATH 检测"
                          onChange={e => setPathDrafts(prev => ({ ...prev, [item.id]: e.target.value }))}
                          className="w-full rounded border border-line bg-sidebar/50 px-2 py-1 text-[11px] text-foreground"
                        />
                        <div className="flex flex-wrap gap-1.5">
                          <button type="button" className={SUBTLE_BTN} disabled={!!busy} onClick={() => void runCliAction(item.id, 'pick')}>
                            <FolderSearch className="h-3 w-3" />选择文件
                          </button>
                          <button type="button" className={SUBTLE_BTN} disabled={!!busy} onClick={() => void runCliAction(item.id, 'savePath')}>
                            <Check className="h-3 w-3" />保存路径
                          </button>
                          {customPath && (
                            <button type="button" className={SUBTLE_BTN} disabled={!!busy} onClick={() => void runCliAction(item.id, 'clearPath')}>
                              恢复自动
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          {/* 可下载安装的其他 CLI */}
          <div className="grid gap-2 border-t border-line/70 pt-2">
            <button
              type="button"
              className="flex items-center gap-1 text-left text-[11px] font-medium text-muted hover:text-foreground"
              onClick={() => setShowUninstalled(v => !v)}
            >
              {showUninstalled ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              可下载 / 安装更多 CLI ({uninstalledItems.length})
            </button>
            {showUninstalled && uninstalledItems.map(item => {
              const open = expandedCli === item.id
              return (
                <div key={item.id} className="grid gap-1.5 rounded-lg border border-line/80 bg-sidebar/30 p-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <i className="dot muted" />
                        <span className="font-medium text-foreground">{item.name}</span>
                        <span className="rounded border border-line bg-background px-1 py-0.5 text-[10px] text-muted">{item.vendor}</span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-muted">{item.description}</div>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {item.installCmd && (
                      <button type="button" className={PRIMARY_BTN} disabled={!!busy} onClick={() => void runCliAction(item.id, 'install')}>
                        <Download className="h-3 w-3" />一键安装
                      </button>
                    )}
                    {item.docsUrl && (
                      <button type="button" className={SUBTLE_BTN} disabled={!!busy} onClick={() => void runCliAction(item.id, 'docs')}>
                        <ExternalLink className="h-3 w-3" />下载 / 官网
                      </button>
                    )}
                    <button type="button" className={SUBTLE_BTN} disabled={!!busy} onClick={() => void runCliAction(item.id, 'pick')}>
                      <FolderSearch className="h-3 w-3" />手动指定路径
                    </button>
                    {item.installCmd && (
                      <button type="button" className={SUBTLE_BTN} onClick={() => setExpandedCli(open ? '' : item.id)}>
                        查看命令
                      </button>
                    )}
                  </div>
                  {open && item.installCmd && (
                    <code className="block break-all rounded border border-line bg-background px-2 py-1 text-[10px] text-foreground">
                      {item.installCmd}
                    </code>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {section === 'api' && (
        <div className="grid gap-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-muted">接入任意 OpenAI / Anthropic 兼容 API，配置后立即可在聊天与子智能体选用。</span>
          </div>

          {!editingApi && (
            <button
              type="button"
              className={PRIMARY_BTN}
              onClick={() => setEditingApi(emptyApiForm())}
            >
              <Plus className="h-3.5 w-3.5" />
              添加 API 接入
            </button>
          )}

          {editingApi && (
            <div className="grid gap-2 rounded-lg border border-line bg-background p-2.5 text-xs">
              <div className="flex items-center justify-between font-medium text-foreground">
                <span className="inline-flex items-center gap-1"><Server className="h-3.5 w-3.5" />{editingApi.id ? '编辑 API 接入' : '新建 API 接入'}</span>
                <button type="button" className={SUBTLE_BTN} onClick={() => setEditingApi(null)}>取消</button>
              </div>

              {!editingApi.id && presets.length > 0 && (
                <div className="grid gap-1">
                  <span className="text-[10px] text-muted">快捷预设：</span>
                  <div className="flex flex-wrap gap-1">
                    {presets.map(p => (
                      <button key={p.id} type="button" className={SUBTLE_BTN} onClick={() => applyPreset(p)}>
                        {p.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <label className="grid gap-1 text-[11px]">
                <span className="text-muted">显示名称</span>
                <input
                  value={editingApi.name}
                  placeholder="例如：DeepSeek / OpenRouter / 中转站"
                  onChange={e => setEditingApi(prev => prev ? { ...prev, name: e.target.value } : prev)}
                  className="w-full rounded border border-line bg-sidebar/50 px-2 py-1 text-xs text-foreground"
                />
              </label>

              <label className="grid gap-1 text-[11px]">
                <span className="text-muted">接口协议</span>
                <select
                  value={editingApi.protocol}
                  onChange={e => setEditingApi(prev => prev ? { ...prev, protocol: e.target.value === 'anthropic' ? 'anthropic' : 'openai' } : prev)}
                  className="w-full rounded border border-line bg-sidebar/50 px-2 py-1 text-xs text-foreground"
                >
                  <option value="openai">OpenAI 兼容（/chat/completions）</option>
                  <option value="anthropic">Anthropic 兼容（/messages）</option>
                </select>
              </label>

              <label className="grid gap-1 text-[11px]">
                <span className="text-muted">API Base URL</span>
                <input
                  value={editingApi.baseUrl}
                  placeholder="https://api.openai.com/v1"
                  onChange={e => setEditingApi(prev => prev ? { ...prev, baseUrl: e.target.value } : prev)}
                  className="w-full rounded border border-line bg-sidebar/50 px-2 py-1 text-xs text-foreground"
                />
              </label>

              <label className="grid gap-1 text-[11px]">
                <span className="text-muted">
                  API Key{editingApi.hasExistingKey ? `（已保存：${editingApi.apiKeyMasked}，留空保持不变）` : '（仅存本机，不上传 Git）'}
                </span>
                <input
                  type="password"
                  value={editingApi.apiKey}
                  placeholder={editingApi.hasExistingKey ? '留空沿用已保存密钥' : 'sk-...'}
                  onChange={e => setEditingApi(prev => prev ? { ...prev, apiKey: e.target.value } : prev)}
                  className="w-full rounded border border-line bg-sidebar/50 px-2 py-1 text-xs text-foreground"
                />
              </label>

              <label className="grid gap-1 text-[11px]">
                <div className="flex items-center justify-between">
                  <span className="text-muted">模型 ID 列表（每行或逗号分隔）</span>
                  <button type="button" className={SUBTLE_BTN} disabled={!!busy} onClick={() => void testApi(editingApi)}>
                    <Zap className="h-3 w-3" />{busy === 'test-api' ? '测试中…' : '测试并拉取模型'}
                  </button>
                </div>
                <textarea
                  rows={3}
                  value={editingApi.modelsText}
                  placeholder={'gpt-4o\ndeepseek-chat'}
                  onChange={e => setEditingApi(prev => prev ? { ...prev, modelsText: e.target.value } : prev)}
                  className="w-full rounded border border-line bg-sidebar/50 p-1.5 text-xs text-foreground"
                />
              </label>

              <div className="flex flex-wrap gap-3 text-[11px]">
                <label className="inline-flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={editingApi.supportsVision}
                    onChange={e => setEditingApi(prev => prev ? { ...prev, supportsVision: e.target.checked } : prev)}
                  />
                  <span>支持图片识图</span>
                </label>
                <label className="inline-flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={editingApi.enabled}
                    onChange={e => setEditingApi(prev => prev ? { ...prev, enabled: e.target.checked } : prev)}
                  />
                  <span>启用该接口</span>
                </label>
              </div>

              <div className="flex justify-end gap-1.5 pt-1">
                <button type="button" className={SUBTLE_BTN} disabled={!!busy} onClick={() => setEditingApi(null)}>取消</button>
                <button type="button" className={PRIMARY_BTN} disabled={!!busy} onClick={() => void submitApi()}>
                  <Check className="h-3.5 w-3.5" />{busy === 'save-api' ? '保存中…' : '保存并生效'}
                </button>
              </div>
            </div>
          )}

          {apiProviders.map(p => (
            <div key={p.id} className="grid gap-1.5 rounded-lg border border-line bg-background p-2.5 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <i className={`dot ${p.enabled ? 'green' : 'muted'}`} />
                    <strong className="text-foreground">{p.name}</strong>
                    <span className="rounded border border-line bg-sidebar px-1 py-0.5 text-[10px] text-muted">
                      {p.protocol === 'anthropic' ? 'Anthropic' : 'OpenAI'}
                    </span>
                  </div>
                  <div className="mt-0.5 break-all text-[10px] text-muted">{p.baseUrl}</div>
                  {p.hasApiKey && <div className="text-[10px] text-muted">Key: {p.apiKeyMasked}</div>}
                </div>
                <label className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-[11px] text-muted">
                  <input
                    type="checkbox"
                    disabled={!!busy}
                    checked={p.enabled}
                    onChange={() => void toggleApiEnabled(p)}
                  />
                  <span>{p.enabled ? '已启用' : '已停用'}</span>
                </label>
              </div>

              <div className="flex flex-wrap gap-1">
                {p.models.map(m => (
                  <span key={m} className="rounded border border-line bg-sidebar px-1.5 py-0.5 text-[10px] text-foreground">
                    {m}
                  </span>
                ))}
              </div>

              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {p.enabled && (
                  <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-line bg-sidebar/50 px-1.5 py-0.5 text-[11px]">
                    <input
                      type="checkbox"
                      disabled={!!busy}
                      checked={allowedSet.has(p.id)}
                      onChange={e => void toggleAllowedCli(p.id, e.target.checked)}
                    />
                    <span>允许并行调用</span>
                  </label>
                )}
                <button type="button" className={SUBTLE_BTN} disabled={!!busy} onClick={() => startEditProvider(p)}>编辑</button>
                <button type="button" className={SUBTLE_BTN} disabled={!!busy} onClick={() => void removeApi(p.id)}>
                  <Trash2 className="h-3 w-3" />删除
                </button>
              </div>
            </div>
          ))}

          {!apiProviders.length && !editingApi && (
            <p className="empty-small">尚未配置自定义 API，点击上方「添加 API 接入」可接入 OpenAI、DeepSeek、OpenRouter、Gemini、Anthropic 或本地 Ollama。</p>
          )}
        </div>
      )}
    </div>
  )
}
