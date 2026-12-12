import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import {
  BookOpen,
  Bot,
  Box,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Ellipsis,
  FolderOpen,
  Layers3,
  MessageSquare,
  MessagesSquare,
  Moon,
  PanelLeft,
  PanelRightOpen,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Store,
  Sun,
  Trash2,
  X,
} from 'lucide-react'
import type { AgentApi, Shop, UpdateStatus } from './api'
import { assertSuccess, label } from './api'
import { useWorkbench, type Workbench } from './useWorkbench'
import { usePreference } from './usePreference'
import {
  Avatar,
  IconButton,
  NativeChatSurface,
  Popover,
  ResizableSidebar,
  SidebarContentViewport,
  SidebarSectionHeader,
} from './Shell'
import { Chat } from './Chat'
import { WindowBar } from './WindowBar'
import { ManagerTasks } from './ManagerTasks'
import { SkillList, SkillView, useSkills } from './Skills'
import { SubAgents, type RoleDialogTarget } from './SubAgents'
import { roleIcons } from './roles'
import { DeleteDialog, EditDialog } from './Dialogs'
import type { DeleteTarget, DialogKind } from './Dialogs'
import { environment, Panels } from './Panels'
import type { Tab } from './Panels'

function loginLabel(value: boolean | null) {
  if (value === null) return '待检测'
  return value ? '已登录' : '未登录'
}

function BrowserEnvironment({ w, collapsed }: { w: Workbench; collapsed?: boolean }) {
  if (!w.api.browser) return null
  const { browser, browserError, openingBrowser } = w
  const running = browser?.edge.running
  const ready = browser?.dxm.loggedIn && browser.canva.loggedIn &&
    browser.canva.materialsTab && browser.canva.makeTab
  const status = openingBrowser ? '打开中…' : running ? '已打开' : browser ? '未打开' :
    browserError ? '检测失败' : '检测中'
  const detail = browserError || browser?.hint || status
  const dot = <i className={`dot ${running ? (ready ? 'green' : 'amber') : 'muted'}`}
    title={`专用浏览器 · ${detail}`} />
  if (collapsed) return dot
  const missingTabs = browser && (!browser.dxm.tab || !browser.canva.materialsTab || !browser.canva.makeTab)
  const canOpen = running === false || browserError || (running && missingTabs &&
    browser.dxm.loggedIn !== false && browser.canva.loggedIn !== false)
  return (
    <section className="browser-environment" aria-label="专用浏览器">
      <div className="browser-heading">
        {dot}专用浏览器
        <small title={browserError || undefined}>{status}</small>
        {canOpen && <button disabled={openingBrowser} onClick={() => void w.openBrowser()}
          aria-label={running ? '打开并补齐浏览器标签' : '打开专用浏览器'}>打开</button>}
      </div>
      {running && browser && <div className="browser-details">
        <span>店小秘 {loginLabel(browser.dxm.loggedIn)}</span>
        <span>Canva {loginLabel(browser.canva.loggedIn)}</span>
        {!ready && <p>{browser.hint}</p>}
      </div>}
    </section>
  )
}

function SidebarRow({ className, target, enabled, onDelete, children, addRole, canAdd, removeLabel }: {
  addRole?: () => void; canAdd?: boolean; removeLabel?: string
  className: string; target: DeleteTarget; enabled: boolean; onDelete: (target: DeleteTarget) => void; children: ReactNode
}) {
  const menuId = useId(), menu = useRef<HTMLDivElement>(null)
  function position(x: number, y: number) {
    if (!menu.current) return
    menu.current.style.left = `${Math.max(4, Math.min(x, window.innerWidth - 148))}px`
    menu.current.style.top = `${Math.max(4, Math.min(y, window.innerHeight - (addRole ? 86 : 48)))}px`
  }
  return <div className={className} onContextMenuCapture={(e) => {
    e.preventDefault()
    e.stopPropagation()
    position(e.clientX, e.clientY)
    menu.current?.showPopover()
    menu.current?.querySelector('button')?.focus()
  }}>
    {children}
    <IconButton className="icon-button row-more" label={`${target.name}的更多操作`} popoverTarget={menuId}
      onClick={(e) => { const box = e.currentTarget.getBoundingClientRect(); position(box.left, box.bottom) }}>
      <Ellipsis />
    </IconButton>
    <div ref={menu} id={menuId} popover="auto" className="row-menu">
      {addRole && <button disabled={!canAdd} onClick={() => { menu.current?.hidePopover(); addRole() }}><Plus />添加子智能体</button>}
      <button disabled={!enabled} onClick={() => { menu.current?.hidePopover(); onDelete(target) }}>
        <Trash2 />{removeLabel || `删除${target.kind}`}
      </button>
    </div>
  </div>
}

export function App({ api }: { api: AgentApi }) {
  const w = useWorkbench(api),
    [left, setLeft] = usePreference('left', true),
    [right, setRight] = usePreference('right', true),
    [dark, setDark] = usePreference('dark', false),
    [envOpen, setEnvOpen] = usePreference('env-open', true)
  const [managersOpen, setManagersOpen] = useState(true),
    [shopsOpen, setShopsOpen] = useState(true),
    [expanded, setExpanded] = useState<Record<string, boolean>>({}),
    [taskExpanded, setTaskExpanded] = useState<Record<string, boolean>>({}),
    [roleDialog, setRoleDialog] = useState<RoleDialogTarget>(),
    [query, search] = useState(''),
    [showSkills, setShowSkills] = useState(false),
    [skillQuery, searchSkills] = useState(''),
    [tab, setTab] = useState<Tab>('home'),
    [dialog, setDialog] = useState<DialogKind>(),
    [deleteTarget, setDeleteTarget] = useState<DeleteTarget>(),
    [menu, setMenu] = useState(''),
    [refreshing, setRefreshing] = useState(''),
    [update, setUpdate] = useState<UpdateStatus | null>(null)
  useEffect(() => {
    if (!api.updater) return
    let live = true
    void api.updater.status().then(s => { if (live && s.hasUpdate) setUpdate(s) }).catch(() => {})
    const off = api.onEvent(e => {
      if (!live) return
      if ((e.type === 'update-available' || e.type === 'update-status') && e.update) {
        setUpdate(e.update.hasUpdate ? e.update : null)
      }
    })
    return () => { live = false; off() }
  }, [api])
  const skills = useSkills(api.skills, showSkills)
  const searchLabel = showSkills ? '搜索技能' : '搜索管家或店铺'
  const searchValue = showSkills ? skillQuery : query
  const setSearchValue = showSkills ? searchSkills : search
  const input = useRef<HTMLInputElement>(null),
    searchNeedle = query.trim().toLowerCase(),
    filters = (...values: (string | undefined)[]) =>
      values.some((v) => v?.toLowerCase().includes(searchNeedle))
  const managers = w.managers.filter((m) => filters(m.title)),
    shops = w.shops.filter((s) =>
      filters(
        label(s),
        s.shopName,
        s.envId,
        w.managers.find((m) => m.managedShops.includes(s.envId))?.title,
      ),
    ),
    other = w.sessions.filter(
      (s) => s.role !== 'manager' && !s.shop && filters(s.title || '新对话'),
    )
  const title = w.manager?.title || (w.shop && label(w.shop)) || w.active?.title || '订单助手',
    hasShop = !!w.shop
  useEffect(() => {
    setMenu('')
    setTab(prev => {
      if (w.managerHome) return 'home'
      if (w.activeRole?.id === 'kefu' && prev === 'kefu-settings') return prev
      return w.activeRole?.panel ?? (hasShop ? (api.getOrderStates ? 'orders' : 'files') : 'home')
    })
    if (w.shop) setExpanded(old => ({ ...old, [w.shop!.envId]: true }))
  }, [w.selected, w.activeRole?.panel, w.activeRole?.id, hasShop, w.rootId])
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
  }, [dark])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setLeft(true)
        requestAnimationFrame(() => input.current?.focus())
      }
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [setLeft])
  const focusSearch = () => {
    setLeft(true)
    requestAnimationFrame(() => input.current?.focus())
  }
  async function newChat() {
    setMenu('')
    const s = await api.createSession({ role: 'chat', title: '新对话' })
    await w.refresh()
    w.select(s.id)
  }
  async function refreshShop(s: Shop) {
    if (refreshing) return
    setRefreshing(s.envId)
    try {
      const result = await api.shops?.refresh?.(s.envId)
      if (result?.cancelled) return
      assertSuccess(result)
      await w.refresh()
      w.setNotice('已刷新 ' + label(s))
    } catch (e) {
      w.report(e)
    } finally {
      setRefreshing('')
    }
  }
  const open = (kind: DialogKind) => {
    setMenu('')
    setDialog(kind)
  }
  const env = environment(w.status)
  return (
    <div className="app">
      {api.windowBar && <WindowBar bar={api.windowBar} w={w} dark={dark}
        skills={showSkills} showSkills={setShowSkills} />}
      <div className="desktop" data-skills-view={showSkills ? '' : undefined}>
        <nav className="rail" aria-label="主导航">
          <span className="brand-tile" title="订单助手">
            <Layers3 />
          </span>
          <IconButton
            label="会话"
            aria-pressed={!showSkills && left && tab !== 'files'}
            onClick={() => {
              setShowSkills(false)
              setLeft(true)
              setManagersOpen(true)
              if (!showSkills) setTab('chats')
            }}
          >
            <MessagesSquare />
          </IconButton>
          <IconButton
            label="店铺"
            onClick={() => {
              setShowSkills(false)
              setLeft(true)
              setShopsOpen(true)
              focusSearch()
            }}
          >
            <Store />
          </IconButton>
          <IconButton
            label="工作区"
            aria-pressed={!showSkills && right && tab === 'files'}
            onClick={() => {
              setShowSkills(false)
              setTab('files')
              setRight(true)
            }}
          >
            <FolderOpen />
          </IconButton>
          {api.skills && <IconButton label="技能" aria-pressed={showSkills} onClick={() => {
            setMenu('')
            setShowSkills(true)
            setLeft(true)
          }}><BookOpen /></IconButton>}
          <div className="rail-bottom">
            <IconButton label={dark ? '切换浅色' : '切换深色'} onClick={() => setDark(!dark)}>
              {dark ? <Sun /> : <Moon />}
            </IconButton>
            <IconButton label="设置" onClick={() => open('settings')}>
              <Settings />
            </IconButton>
          </div>
        </nav>
        {left && (
          <ResizableSidebar
            side="left"
            className="sidebar relative flex min-h-0 shrink-0 flex-col"
            data-sidebar-content-shell=""
          >
            <header className="brand">
              {showSkills ? <BookOpen /> : <Box />}
              <strong>{showSkills ? '技能' : '订单助手'}</strong>
            </header>
            <label className="search sidebar-search">
              <Search />
              <input
                ref={input}
                aria-label={searchLabel}
                value={searchValue}
                onChange={(e) => setSearchValue(e.target.value)}
                placeholder={searchLabel}
              />
              {searchValue ? (
                <button aria-label="清空搜索" onClick={() => setSearchValue('')}>
                  <X />
                </button>
              ) : (
                <kbd>Ctrl K</kbd>
              )}
            </label>
            {showSkills && <SkillList skills={skills} query={skillQuery} />}
            <SidebarContentViewport hidden={showSkills}>
              <SidebarSectionHeader
                title="管家"
                expanded={managersOpen}
                onToggle={() => setManagersOpen(!managersOpen)}
                actions={
                  <IconButton label="新建管家" onClick={() => open('new-manager')}>
                    <Plus />
                  </IconButton>
                }
              />
              {managersOpen && (
                <div className="nav-rows">
                  {managers.map((m) => (
                    <SidebarRow target={{ kind: '管家', id: m.id, name: m.title }}
                      enabled={!!api.managers?.remove} onDelete={setDeleteTarget}
                      className={`manager-row nav-row ${w.rootId === m.id ? 'selected' : ''}`}
                      key={m.id}
                    >
                      <Avatar manager={m} api={api} refresh={w.refresh} report={w.report} />
                      <button onClick={() => w.select(m.id)} className="row-body">
                        <strong>{m.title}</strong>
                        <small>{m.managedShops.length} 家店铺</small>
                      </button>
                      <i
                        className={`dot ${w.sessions.find((s) => s.id === m.id)?.busy ? 'amber' : 'green'}`}
                      />
                    </SidebarRow>
                  ))}
                  {!w.managers.length && !query && w.ready && (
                    <button className="panel-row" onClick={() => open('new-manager')}>
                      <Plus />
                      创建首位管家
                    </button>
                  )}
                </div>
              )}
              {api.shops && (
                <>
                  <SidebarSectionHeader
                    title="店铺"
                    expanded={shopsOpen}
                    onToggle={() => setShopsOpen(!shopsOpen)}
                    actions={
                      <>
                        {api.shops.detectAndImport && (
                          <IconButton label="导入店铺" onClick={() => open('import')}>
                            <Plus />
                          </IconButton>
                        )}
                      </>
                    }
                  />
                  {shopsOpen && (
                    <div className="nav-rows">
                      {shops.map((s) => {
                        const owner = w.managers.find((m) => m.managedShops.includes(s.envId))
                        const children = w.sessions.filter(child => child.shop?.envId === s.envId && !child.taskParentId)
                        const open = !!expanded[s.envId]
                        const toggle = () => setExpanded(old => ({ ...old, [s.envId]: !old[s.envId] }))
                        return <Fragment key={s.envId}>
                          <SidebarRow target={{ kind: '店铺', id: s.envId, name: label(s) }}
                            addRole={api.shopRoles && (() => setRoleDialog({ shop: s }))} canAdd={children.length < w.roles.length}
                            enabled={!!api.shops?.remove} onDelete={setDeleteTarget}
                            className={`nav-row shop-row gap-x-1.5! ${!open && w.shop?.envId === s.envId ? 'selected' : ''}`}
                          >
                            {api.shopRoles && <IconButton label={`${open ? '折叠' : '展开'}${label(s)}的子智能体`} aria-expanded={open} onClick={toggle}>
                              {open ? <ChevronDown /> : <ChevronRight />}</IconButton>}
                            <span className="shop-icon">
                              <Store />
                              <i
                                className={`dot ${s.incomplete ? 'amber' : 'green'}`}
                                title={s.incomplete ? '缓存不完整' : '已导入'}
                              />
                            </span>
                            <button
                              className="row-body"
                              title={[s.shopName, s.envId, owner?.title]
                                .filter(Boolean)
                                .join(' · ')}
                              onClick={api.shopRoles ? toggle : () => void w.selectShop(s).catch(w.report)}
                            >
                              <strong>{label(s)}</strong>
                              <small>
                                {s.shopName || s.envId} · {owner?.title || '未分配'}
                              </small>
                            </button>
                            {typeof (s.pendingCount ?? s.orderCount) === 'number' && (
                              <span
                                className="count"
                                title={
                                  typeof s.pendingCount === 'number' ? '待处理数' : '缓存订单数'
                                }
                              >
                                {s.pendingCount ?? s.orderCount}
                              </span>
                            )}
                            {api.shops?.refresh && (
                              <IconButton
                                label={`刷新店铺 ${label(s)}`}
                                disabled={!!refreshing}
                                onClick={() => void refreshShop(s)}
                              >
                                <RefreshCw
                                  className={refreshing === s.envId ? 'animate-spin' : ''}
                                />
                              </IconButton>
                            )}
                          </SidebarRow>
                          {open && w.roles.map(role => {
                            const child = children.find(c => (c.shopRole ?? 'shipper') === role.id)
                            if (!child) return null
                            const Icon = roleIcons[role.icon], busy = w.sessionBusy(child)
                            const unread = (child.unread || 0) + (w.chatUnread[child.id] || 0)
                            const taskSubs = (role.id === 'shipper' || role.id === 'kefu')
                              ? w.sessions.filter(ts => ts.taskParentId === child.id && ts.shop?.envId === child.shop?.envId && ts.parentId === child.parentId)
                              : []
                            const tasksOpen = taskSubs.length > 0 && taskExpanded[child.id] !== false
                            const isKefuRole = role.id === 'kefu'
                            return <div className="ml-6 border-l border-line pl-1" key={child.id}>
                              <SidebarRow className={`nav-row shop-row ${w.rootId === child.id ? 'selected' : ''}`}
                                target={{ kind: '对话', id: child.id, name: `${label(s)}的${role.name}` }}
                                enabled={!!api.deleteSession && !busy} removeLabel={`移除${role.name}`} onDelete={() => setRoleDialog({ shop: s, remove: child })}>
                                {taskSubs.length > 0 && (
                                  <IconButton
                                    label={`${tasksOpen ? '折叠' : '展开'}${role.name}的子智能体`}
                                    aria-expanded={tasksOpen}
                                    onClick={() => setTaskExpanded(old => ({ ...old, [child.id]: !tasksOpen }))}
                                  >
                                    {tasksOpen ? <ChevronDown /> : <ChevronRight />}
                                  </IconButton>
                                )}
                                <span className="shop-icon"><Icon /><i className={`dot ${busy || unread ? 'amber' : 'green'}`} /></span>
                                <button className="row-body" onClick={() => w.select(child.id)}><strong>{role.name}</strong>
                                  <small>{busy ? '工作中' : taskSubs.length ? `${taskSubs.length} 个${isKefuRole ? '买家会话' : '任务子智能体'}` : unread ? '有新消息' : '空闲'}</small></button>
                                {unread > 0 && <span className="count" aria-label={`${unread} 条未读`}>{unread}</span>}
                              </SidebarRow>
                              {tasksOpen && taskSubs.map(ts => {
                                const tsBusy = w.sessionBusy(ts)
                                const tsUnread = (ts.unread || 0) + (w.chatUnread[ts.id] || 0)
                                const meta = ts.taskMeta
                                const isKefuSub = isKefuRole || meta?.kind === 'kefu-thread'
                                const st = tsBusy ? 'running' : (meta?.status || 'done')
                                const dotClass = st === 'failed' ? 'red' : (st === 'running' || st === 'waiting' || st === 'queued' || tsUnread > 0) ? 'amber' : 'green'
                                const subText = isKefuSub
                                  ? (tsBusy ? '工作中' : (meta?.statusText || (tsUnread ? '有新消息' : '已保存')))
                                  : [
                                      meta?.cliName,
                                      tsBusy ? '工作中' : (meta?.statusText || (tsUnread ? '有新消息' : '空闲')),
                                    ].filter(Boolean).join(' · ')
                                const subKind = isKefuSub ? '买家子智能体' : '任务子智能体'
                                return (
                                  <div className="ml-5 border-l border-line pl-1" key={ts.id}>
                                    <SidebarRow
                                      className={`nav-row shop-row task-sub-row ${w.rootId === ts.id ? 'selected' : ''}`}
                                      target={{ kind: subKind, id: ts.id, name: ts.title || subKind }}
                                      enabled={!!api.deleteSession}
                                      removeLabel={isKefuSub ? '删除会话' : '删除任务'}
                                      onDelete={setDeleteTarget}
                                    >
                                      <span className="shop-icon">
                                        {isKefuSub ? <MessageSquare /> : <Bot />}
                                        <i className={`dot ${dotClass}`} />
                                      </span>
                                      <button
                                        className="row-body"
                                        title={isKefuSub
                                          ? [ts.title, ...(meta?.tags || [])].filter(Boolean).join(' · ')
                                          : [ts.title, meta?.listingLabel, meta?.orderIds?.map(id => `#${id}`).join('、')].filter(Boolean).join(' · ')}
                                        onClick={() => w.select(ts.id)}
                                      >
                                        <strong>{ts.title || subKind}</strong>
                                        <small>{subText}</small>
                                      </button>
                                      {tsUnread > 0 && <span className="count" aria-label={`${tsUnread} 条未读`}>{tsUnread}</span>}
                                      {api.deleteSession && (
                                        <IconButton
                                          className="icon-button task-sub-delete"
                                          label={`删除 ${ts.title || subKind}`}
                                          onClick={(e) => {
                                            e.stopPropagation()
                                            setDeleteTarget({ kind: subKind, id: ts.id, name: ts.title || subKind })
                                          }}
                                        >
                                          <Trash2 />
                                        </IconButton>
                                      )}
                                    </SidebarRow>
                                  </div>
                                )
                              })}
                            </div>
                          })}
                          {open && !children.length && <button className="panel-row ml-6" onClick={() => setRoleDialog({ shop: s })}><Plus />添加子智能体</button>}
                        </Fragment>
                      })}
                      {!w.shops.length && !query && <p className="nav-empty">暂无店铺</p>}
                    </div>
                  )}
                </>
              )}
              <SidebarSectionHeader
                title="其他对话"
                actions={
                  <IconButton label="新建对话" onClick={() => void newChat().catch(w.report)}>
                    <Plus />
                  </IconButton>
                }
              />
              <div className="nav-rows">
                {other.map((s) => (
                  <SidebarRow key={s.id} target={{ kind: '对话', id: s.id, name: s.title || '新对话' }}
                    enabled={!!api.deleteSession} onDelete={setDeleteTarget}
                    className={`nav-row single ${s.id === w.selected ? 'selected' : ''}`}>
                    <MessageSquare />
                    <button className="row-body" onClick={() => w.select(s.id)}><strong>{s.title || '新对话'}</strong></button>
                  </SidebarRow>
                ))}
              </div>
              {query && !managers.length && !shops.length && !other.length && (
                <p className="nav-empty">没有匹配的结果</p>
              )}
            </SidebarContentViewport>
            <section className="env" hidden={showSkills}>
              <button
                className="env-toggle"
                aria-expanded={envOpen}
                onClick={() => setEnvOpen(!envOpen)}
              >
                {envOpen ? <ChevronDown /> : <ChevronRight />}环境状态
                {!envOpen && (
                  <span>
                    {env.map((s) => (
                      <i
                        key={s.label}
                        title={s.label}
                        className={`dot ${s.ok ? 'green' : 'muted'}`}
                      />
                    ))}
                    <BrowserEnvironment w={w} collapsed />
                  </span>
                )}
              </button>
              {envOpen &&
                env.map((s) => (
                  <div key={s.label} title={s.detail}>
                    <i className={`dot ${s.ok ? 'green' : 'muted'}`} />
                    {s.label}
                    <small>{s.ok === undefined ? '检测中' : s.ok ? '可用' : '未就绪'}</small>
                  </div>
                ))}
              {envOpen && <BrowserEnvironment w={w} />}
            </section>
          </ResizableSidebar>
        )}
        <NativeChatSurface working={w.working}>
          <header className="titlebar">
            <IconButton label="切换左栏" onClick={() => setLeft(!left)}>
              <PanelLeft />
            </IconButton>
            <span className="divider" />
            <span className="crumb">{w.manager ? '管家' : w.managerHome?.title || (w.shop ? '店铺' : '会话')}</span>
            <ChevronRight />
            <strong
              onDoubleClick={() => {
                if (api.renameSession && w.active) open('rename')
              }}
            >
              {title}
            </strong>
            {w.activeRole && <><ChevronRight /><strong>{w.activeRole.name}</strong></>}
            {w.active?.taskParentId && (
              <>
                <ChevronRight />
                <strong>{w.active.title || '任务子智能体'}</strong>
              </>
            )}
            <span className="busy-indicator">
              <i className={`dot ${w.working ? 'amber' : 'green'}`} />
              {w.working ? '工作中' : '空闲'}
            </span>
            <div className="end anchor">
              <IconButton label="会话操作" onClick={() => setMenu(menu ? '' : 'session')}>
                <Ellipsis />
              </IconButton>
              {menu === 'session' && (
                <Popover className="align-end" close={() => setMenu('')}>
                  <button onClick={() => void newChat().catch(w.report)}>
                    <Plus />
                    新建对话
                  </button>
                  {api.renameSession && w.active && (
                    <button onClick={() => open('rename')}>
                      <Pencil />
                      重命名
                    </button>
                  )}
                  {w.active && (
                    <button disabled={w.manager ? !api.managers?.remove : !api.deleteSession} onClick={() => {
                      setMenu('')
                      if (w.active?.taskParentId) setDeleteTarget({ kind: '任务子智能体', id: w.selected, name: w.active.title || '任务子智能体' })
                      else if (w.shop && w.activeRole) setRoleDialog({ shop: w.shop, remove: w.active })
                      else setDeleteTarget({ kind: w.manager ? '管家' : '对话', id: w.selected, name: title })
                    }}>
                      <Trash2 />
                      {w.active?.taskParentId ? '删除任务子智能体' : w.activeRole ? `移除${w.activeRole.name}` : `删除${w.manager ? '管家' : '对话'}`}
                    </button>
                  )}
                </Popover>
              )}
            </div>
            <IconButton label="切换右栏" aria-pressed={right} onClick={() => setRight(!right)}>
              <PanelRightOpen />
            </IconButton>
          </header>
          {w.managerHome && <ManagerTasks key={w.rootId} w={w} />}
          <Chat w={w} />
        </NativeChatSurface>
        {showSkills && <SkillView skills={skills} toggleSidebar={() => setLeft(!left)} />}
        {right && (
          <Panels
            w={w}
            tab={tab}
            setTab={setTab}
            close={() => setRight(false)}
            manage={() => open('manage-shops')}
          />
        )}
      </div>
      <footer className="statusbar">
        <span>
          <Layers3 />
          本地工作区
        </span>
        <div>
          {update?.hasUpdate && update.latestVersion && api.updater && (
            <button
              title={
                update.stage === 'ready'
                  ? `点击立即安装 v${update.latestVersion} 并重启`
                  : update.stage === 'downloading'
                    ? '点击打开设置查看下载进度'
                    : update.assetName
                      ? `在应用内下载并更新 ${update.assetName}`
                      : '在应用内下载新版本'
              }
              onClick={() => {
                if (update.stage === 'ready' && api.updater?.install) {
                  void api.updater.install().catch(w.report)
                } else if (update.stage === 'downloading' || update.stage === 'verifying' || update.stage === 'installing') {
                  open('settings')
                } else if (api.updater?.download) {
                  void api.updater.download().catch(w.report)
                } else {
                  void api.updater?.openDownload('asset').catch(w.report)
                }
              }}
            >
              <i className={`dot ${update.stage === 'ready' ? 'green' : 'amber'}`} />
              {update.stage === 'ready'
                ? `v${update.latestVersion} 已就绪 · 重启安装`
                : update.stage === 'downloading'
                  ? `更新下载中 ${update.percent || 0}%`
                  : update.stage === 'verifying'
                    ? '正在校验更新…'
                    : update.stage === 'installing'
                      ? '正在重启安装…'
                      : `新版本 v${update.latestVersion} · 立即更新`}
            </button>
          )}
          {env.map((s) => (
            <button
              key={s.label}
              title={s.detail}
              onClick={() => {
                setShowSkills(false)
                setTab('connectors')
                setRight(true)
              }}
            >
              <i className={`dot ${s.ok ? 'green' : 'muted'}`} />
              {s.label}
            </button>
          ))}
        </div>
      </footer>
      {roleDialog && <SubAgents w={w} target={roleDialog} close={() => setRoleDialog(undefined)} />}
      {deleteTarget && <DeleteDialog target={deleteTarget} w={w} close={() => setDeleteTarget(undefined)} />}
      {dialog && (
        <EditDialog
          key={dialog + w.selected}
          kind={dialog}
          w={w}
          manager={w.managerHome}
          close={() => setDialog(undefined)}
        />
      )}
      {w.notice && (
        <div className="toast" role="status">
          <CircleHelp />
          {w.notice}
          <IconButton label="关闭提示" onClick={() => w.setNotice('')}>
            <X />
          </IconButton>
        </div>
      )}
    </div>
  )
}
