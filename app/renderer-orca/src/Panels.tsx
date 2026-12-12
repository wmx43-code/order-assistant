import { useEffect, useId, useState, type ReactNode } from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  CalendarClock,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  CircleDot,
  File,
  Folder,
  FolderOpen,
  House,
  ListChecks,
  LoaderCircle,
  MessageSquare,
  PanelRightClose,
  Play,
  Plug,
  Search,
  Settings2,
  SlidersHorizontal,
  Store,
  ToggleLeft,
  ToggleRight,
  Trash2,
} from 'lucide-react'
import type { Workbench } from './useWorkbench'
import { usePreference } from './usePreference'
import { OneTimeTask, scheduleLabel } from './OneTimeTask'
import { ReplyMode } from './ReplyMode'
import type { Automation, FileEntry, Item, Status } from './api'
import { assertSuccess, errorText, label } from './api'
import { Avatar, IconButton, ResizableSidebar, RightSidebarPanelCard } from './Shell'
import { Orders } from './Orders'
import { KefuPanel } from './KefuPanel'
import { KefuSettingsPanel } from './KefuSettingsPanel'
import { MeishuPanel } from './MeishuPanel'
import { ConnectorsPanel } from './ConnectorsPanel'
import { roleIcons } from './roles'
import { ShopSettingsPanel } from './ShopSettings'

export function environment(s: Status) {
  return [
    {
      label: '模型 CLI',
      ok: s.clis?.some((c) => c.available ?? c.installed),
      detail: s.clis
        ? `${s.clis.filter((c) => c.available ?? c.installed).length} 个可用`
        : '等待检测',
    },
    { label: 'AdsPower', ok: s.ads?.ok, detail: s.ads?.detail || '等待检测' },
    {
      label: '店小秘',
      ok: s.dxm?.ok ?? s.dxm?.loggedIn,
      detail:
        s.dxm?.detail ||
        (s.dxm?.loggedIn ? '已登录' : s.dxm?.edgeRunning ? '等待登录' : '等待连接'),
    },
  ]
}
export type Tab = 'home' | 'connectors' | 'chats' | 'files' | 'orders' | 'kefu' | 'kefu-settings' | 'meishu' | 'shop-settings'
function HomeSection({ name, title, icon, count, action, children }: {
  name: 'shops' | 'items' | 'automations'
  title: string
  icon: ReactNode
  count: number
  action?: ReactNode
  children: ReactNode
}) {
  const [open, setOpen] = usePreference(`home-${name}-open`, true)
  const contentId = useId()
  return (
    <section>
      <h3>
        <button
          type="button"
          className="home-section-toggle"
          aria-expanded={open}
          aria-controls={contentId}
          title={`${open ? '折叠' : '展开'}${title}`}
          onClick={() => setOpen(value => !value)}
        >
          {open ? <ChevronDown /> : <ChevronRight />}
          {icon}
          {title}
          <span className="count">{count}</span>
        </button>
        {action}
      </h3>
      <div id={contentId} hidden={!open}>{children}</div>
    </section>
  )
}

function Home({ w, manage }: { w: Workbench; manage: () => void }) {
  const m = w.manager,
    [items, setItems] = useState<Item[]>([]),
    [automations, setAutomations] = useState<Automation[]>([]),
    [rev, change] = useState(0),
    [running, setRunning] = useState(''),
    [confirm, setConfirm] = useState('')
  useEffect(() => {
    let live = true
    const id = m?.id
    if (!id) return
    function load() {
      if (id) {
        void w.api.manager
          ?.items(id)
          .then((r) => {
            if (live) setItems(r)
          })
          .catch(w.report)
        void w.api.automations
          ?.list(id)
          .then((r) => {
            if (live) setAutomations(r)
          })
          .catch(w.report)
      }
    }
    load()
    const unsub1 = w.api.manager?.onItemsChanged?.(load),
      unsub2 = w.api.automations?.onChanged?.(load)
    return () => {
      live = false
      unsub1?.()
      unsub2?.()
    }
  }, [m?.id, w.api, rev, w.report])
  async function action(a: Automation, method: 'toggle' | 'run' | 'remove') {
    const api = w.api.automations
    if (!api || running) return
    setRunning(a.id)
    try {
      const result =
        method === 'run'
          ? await api.runNow?.(a.id)
          : method === 'remove'
            ? await api.remove?.(a.id)
            : await api.setEnabled?.(a.id, !a.enabled)
      assertSuccess(result)
      setConfirm('')
      change((n) => n + 1)
    } catch (e) {
      w.report(e)
    } finally {
      setRunning('')
    }
  }
  const owned = w.shops.filter((s) => m?.managedShops.includes(s.envId)),
    sorted = [...items].sort(
      (a, b) => Number(b.status === 'needs-user') - Number(a.status === 'needs-user'),
    )
  return (
    <div className="panel-scroll home">
      <header className="profile">
        {m ? (
          <Avatar manager={m} api={w.api} refresh={w.refresh} report={w.report} large />
        ) : (
          <span className="avatar large">
            <MessageSquare />
          </span>
        )}
        <h2>{m?.title || w.active?.title || '管家主页'}</h2>
        <p>
          <i className={`dot ${w.working ? 'amber' : 'green'}`} />
          {w.working ? '工作中' : '空闲'}
          {m && <> · 管理 {m.managedShops.length} 家店铺</>}
        </p>
      </header>
      {m && (
        <HomeSection
          name="shops"
          title="负责的店铺"
          icon={<Store />}
          count={m.managedShops.length}
          action={w.api.managers?.setShops && (
            <IconButton label="管理负责的店铺" onClick={manage}>
              <Settings2 />
            </IconButton>
          )}
        >
          {owned.map((s) => (
            <div key={s.envId}>
              <button className="panel-row" onClick={() => void w.selectShop(s).catch(w.report)}>
                <Store />
                <span>{label(s)}</span>
                <ChevronRight />
              </button>
              <ReplyMode w={w} member={w.managed?.find(member => member.shop?.envId===s.envId && !member.taskParentId && member.shopRole==='kefu')} />
            </div>
          ))}
          {!owned.length && <p className="empty-small">尚未分配店铺</p>}
        </HomeSection>
      )}
      <HomeSection
        name="items"
        title="事项"
        icon={<ListChecks />}
        count={sorted.length + w.pending.length + Number(w.working)}
      >
        {w.pending.map((p) => (
          <div className="item" key={p.requestId}>
            <i className="dot amber" />
            <div>
              {p.summary || p.tool}
              <small>等待确认</small>
            </div>
          </div>
        ))}
        {sorted.map((item) => (
          <button
            className="item"
            key={item.id}
            disabled={item.childId ? !w.managed.some(s => s.id === item.childId) : !item.shop}
            onClick={() => {
              if (item.childId) w.openManaged(item.childId)
              else if (item.shop) void w.selectShop(item.shop).catch(w.report)
            }}
          >
            <i className={`dot ${item.status === 'needs-user' ? 'amber' : 'green'}`} />
            <span>
              {item.title}
              <small>
                {item.shop && label(item.shop)} · {item.roleName && `${item.roleName} · `}
                {item.statusText || ({'needs-user':'等待处理',queued:'排队中',running:'工作中',done:'已完成',failed:'失败'} as Record<string,string>)[item.status] || item.status}
              </small>
            </span>
          </button>
        ))}
        {w.working && (
          <div className="item">
            <LoaderCircle />
            正在回复
          </div>
        )}
        {!sorted.length && !w.pending.length && !w.working && (
          <p className="empty-small">
            <CheckCheck />
            暂无待办事项
          </p>
        )}
      </HomeSection>
      <HomeSection name="automations" title="自动化" icon={<CalendarClock />} count={automations.length}>
        <OneTimeTask w={w} shops={owned} />
        {automations.map((a) => (
          <div className="automation" key={a.id}>
            <strong>{a.title}</strong>
            <small>{scheduleLabel(a)}</small>
            {a.lastResult?.summary && <small>{a.lastResult.summary}</small>}
            <div className="actions">
              {w.api.automations?.setEnabled && (a.schedule?.kind !== 'once' || (a.lastRunAt == null && !a.lastResult)) && (
                <IconButton
                  disabled={!!running}
                  label={a.enabled ? '暂停自动化' : '启用自动化'}
                  onClick={() => void action(a, 'toggle')}
                >
                  {a.enabled ? <ToggleRight /> : <ToggleLeft />}
                </IconButton>
              )}
              {w.api.automations?.runNow && (a.schedule?.kind !== 'once' || a.lastRunAt == null) && (
                <IconButton
                  disabled={!!running}
                  label="立即运行"
                  onClick={() => void action(a, 'run')}
                >
                  <Play />
                </IconButton>
              )}
              {w.api.automations?.remove &&
                (confirm === a.id ? (
                  <button disabled={!!running} onClick={() => void action(a, 'remove')}>
                    确认删除
                  </button>
                ) : (
                  <IconButton label="删除自动化" onClick={() => setConfirm(a.id)}>
                    <Trash2 />
                  </IconButton>
                ))}
            </div>
          </div>
        ))}
        {!automations.length && <p className="empty-small">暂无自动化</p>}
        {w.api.automations && <p className="hint">也可在管家对话里安排一次性或重复任务。</p>}
      </HomeSection>
    </div>
  )
}
function Files({ w }: { w: Workbench }) {
  const base = w.shop?.folder || ''
  const [expanded, expand] = useState(new Set<string>()),
    [path, pathTo] = useState(base),
    [query, search] = useState(''),
    [rows, setRows] = useState<(FileEntry & { path: string })[]>([]),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(false),
    [rev, change] = useState(0)
  useEffect(() => {
    let live = true
    setLoading(true)
    setError('')
    setRows([])
    async function read() {
      const result: (FileEntry & { path: string })[] = []
      const needle = query.trim().toLowerCase()
      async function walk(dir: string) {
        for (const row of await w.api.listWorkspace(dir || undefined)) {
          if (!live) return
          const child = [dir, row.name].filter(Boolean).join('/')
          if (!needle || (row.isDir && row.name.toLowerCase().includes(needle)))
            result.push({ ...row, path: child })
          if (row.isDir && (needle || expanded.has(child))) await walk(child)
        }
      }
      await walk(path)
      if (live) setRows(result)
    }
    void read()
      .catch((e) => live && setError(errorText(e)))
      .finally(() => live && setLoading(false))
    return () => {
      live = false
    }
  }, [path, query, w.api, w.workspaceRevision, rev, expanded])
  return (
    <div className="panel-scroll">
      <h2 className="panel-heading">
        <FolderOpen />
        工作区
      </h2>
      <div className="path-label" title={w.settings.workspaceDir}>
        {[w.settings.workspaceDir || '工作区', path].filter(Boolean).join(' / ')}
        {w.api.chooseWorkspaceDir && (
          <button
            onClick={() =>
              void w.api
                .chooseWorkspaceDir?.()
                .then(async (dir) => {
                  if (dir) {
                    w.setSettings(await w.api.getSettings())
                    pathTo('')
                    change((n) => n + 1)
                  }
                })
                .catch(w.report)
            }
          >
            更换
          </button>
        )}
      </div>
      <label className="search">
        <Search />
        <input placeholder="搜索文件夹" value={query} onChange={(e) => search(e.target.value)} />
      </label>
      <div className="actions">
        <button onClick={() => change((n) => n + 1)}>刷新</button>
        <button onClick={() => void w.api.openWorkspacePath(path).catch(w.report)}>打开目录</button>
        {w.api.revealWorkspacePath && (
          <button onClick={() => void w.api.revealWorkspacePath?.(path).catch(w.report)}>
            显示目录位置
          </button>
        )}
      </div>
      {path && path !== base && (
        <button
          className="panel-row"
          onClick={() => pathTo(path.split('/').slice(0, -1).join('/'))}
        >
          <ArrowLeft />
          上一级 · {path}
        </button>
      )}
      {loading && <p className="empty-small">正在读取…</p>}
      {error && <p className="error">{error}</p>}
      {!loading && !error && !rows.length && (
        <p className="empty-small">{query ? '没有匹配的文件夹' : '文件夹为空'}</p>
      )}
      {rows.map((f) => (
        <div
          className="file-row"
          key={f.path}
          style={{
            paddingLeft: query
              ? 0
              : Math.min(
                  60,
                  12 * (f.path.split('/').length - path.split('/').filter(Boolean).length - 1),
                ),
          }}
        >
          <button
            className="panel-row"
            onClick={() =>
              f.isDir
                ? query
                  ? (pathTo(f.path), search(''))
                  : expand((old) => {
                      const next = new Set(old)
                      if (next.has(f.path)) next.delete(f.path)
                      else next.add(f.path)
                      return next
                    })
                : void w.api.openWorkspacePath(f.path).catch(w.report)
            }
          >
            {f.isDir ? <Folder /> : <File />}
            <span>{query ? f.path : f.name}</span>
            {f.isDir && <ChevronRight />}
          </button>
          {w.api.revealWorkspacePath && (
            <IconButton
              label="在文件夹中显示"
              onClick={() => void w.api.revealWorkspacePath?.(f.path).catch(w.report)}
            >
              <ArrowUpRight />
            </IconButton>
          )}
        </div>
      ))}
    </div>
  )
}
const tabs = [
  { id: 'home', label: '主页', icon: House },
  { id: 'connectors', label: '连接器', icon: Plug },
  { id: 'chats', label: '聊天', icon: MessageSquare },
  { id: 'files', label: '文件', icon: Folder },
  { id: 'shop-settings', label: '店铺设置', icon: Settings2 },
] as const
export function Panels({
  w,
  tab,
  setTab,
  close,
  manage,
}: {
  w: Workbench
  tab: Tab
  setTab: (tab: Tab) => void
  close: () => void
  manage: () => void
}) {
  const chatRows = w.sessions.filter(
    (s) =>
      s.id === w.selected ||
      (w.manager && s.parentId === w.manager.id) ||
      (w.shop && s.shop?.envId === w.shop.envId),
  )
  return (
    <ResizableSidebar side="right" className="right-panel" data-right-sidebar-open="">
      <div className="panel-bar">
        <div className="tabs" role="tablist" aria-label="侧栏视图">
          {w.managerHome && !w.manager && <button role="tab" aria-selected={tab==='home'} onClick={()=>setTab('home')}><House />管家</button>}
          {tabs
            .filter(t => (t.id !== 'shop-settings' || w.shop) && !(t.id === 'home' && w.managerHome && !w.manager && !w.activeRole && !w.api.getOrderStates))
            .flatMap((t) => {
              if (t.id === 'home' && w.activeRole && w.activeRole.id !== 'shipper') {
                const primary = { id: w.activeRole.panel as Tab, label: w.activeRole.id === 'kefu' ? '消息' : '设计', icon: roleIcons[w.activeRole.icon] }
                if (w.activeRole.id === 'kefu') {
                  return [primary, { id: 'kefu-settings' as const, label: '客服设置', icon: SlidersHorizontal }]
                }
                return [primary]
              }
              if (t.id === 'home' && w.shop && w.api.getOrderStates) {
                return [{ id: 'orders' as const, label: '订单', icon: Store }]
              }
              return [t]
            })
            .map((t) => (
              <button
                key={t.id}
                role="tab"
                title={t.label}
                aria-selected={t.id === tab}
                onClick={() => setTab(t.id)}
              >
                <t.icon />
                {t.label}
              </button>
            ))}
        </div>
        <IconButton label="收起右栏" onClick={close}>
          <PanelRightClose />
        </IconButton>
      </div>
      <RightSidebarPanelCard>
        {tab === 'home' && <Home key={w.rootId} w={w.managerHome && !w.manager ? {
          ...w,manager:w.managerHome,working:w.managerWorking,pending:w.managerPending,
        } : w} manage={manage} />}
        {tab === 'kefu' && w.activeRole?.id === 'kefu' && <KefuPanel key={w.selected} w={w} />}
        {tab === 'kefu-settings' && w.activeRole?.id === 'kefu' && <KefuSettingsPanel key={w.selected} w={w} />}
        {tab === 'meishu' && w.activeRole?.id === 'meishu' && <MeishuPanel key={w.selected} w={w} />}
        {tab === 'orders' && w.shop && (!w.activeRole || w.activeRole.id === 'shipper') && w.api.getOrderStates && <Orders key={w.selected} w={w} />}
        {tab === 'files' && <Files key={w.selected + (w.settings.workspaceDir || '')} w={w} />}
        {tab === 'shop-settings' && w.shop && <ShopSettingsPanel key={w.shop.envId} api={w.api} envId={w.shop.envId} />}
        {tab === 'connectors' && <ConnectorsPanel w={w} />}
        {tab === 'chats' && (
          <div className="panel-scroll">
            <h2 className="panel-heading">
              <MessageSquare />
              相关对话
            </h2>
            {chatRows.map((s) => (
              <button className="panel-row" key={s.id} onClick={() => w.managerHome ? w.openManaged(s.id === w.rootId ? '' : s.id) : w.select(s.id)}>
                <CircleDot />
                <span>{s.title || '未命名对话'}</span>
                <ChevronRight />
              </button>
            ))}
            {!chatRows.length && <p className="empty-small">暂无对话</p>}
          </div>
        )}
      </RightSidebarPanelCard>
    </ResizableSidebar>
  )
}
