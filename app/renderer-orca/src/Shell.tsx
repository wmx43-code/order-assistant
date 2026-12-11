// Adapted from Orca's React shell at c5f421a. Source paths and MIT terms in ../../third_party_notices.md.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ButtonHTMLAttributes, ComponentPropsWithoutRef, PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import { ChevronDown, ChevronRight, UserRound } from 'lucide-react'
import { Button } from './components/ui/button'
import type { AgentApi, Manager } from './api'
import { assertSuccess } from './api'

export function ResizableSidebar({ side, children, ...props }: ComponentPropsWithoutRef<'aside'> & {
  side: 'left' | 'right'
}) {
  const panel = useRef<HTMLElement>(null)
  const stopDrag = useRef<() => void>(null)
  const key = `orca-ui-${side}-width`
  const direction = side === 'left' ? 1 : -1
  const name = side === 'left' ? '左栏' : '右栏'

  useLayoutEffect(() => {
    const width = Number(localStorage.getItem(key))
    if (Number.isFinite(width) && width > 0) panel.current?.style.setProperty('--sidebar-width', `${width}px`)
    return () => stopDrag.current?.()
  }, [key])

  function start(event: ReactPointerEvent<HTMLDivElement>) {
    const sidebar = panel.current
    const root = document.documentElement
    if (!sidebar || event.button !== 0 || !event.isPrimary || root.classList.contains('resizing-sidebar')) return

    const { currentTarget: handle, pointerId, clientX: startX } = event
    const startWidth = sidebar.getBoundingClientRect().width
    const preferredWidth = sidebar.style.getPropertyValue('--sidebar-width')
    const controller = new AbortController()
    const options = { signal: controller.signal }
    let moved = false

    const move = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId) return
      const delta = (pointer.clientX - startX) * direction
      if (!delta && !moved) return
      moved = true
      sidebar.style.setProperty('--sidebar-width', `${Math.max(0, startWidth + delta)}px`)
    }

    const finish = (pointer?: PointerEvent) => {
      if (pointer && pointer.pointerId !== pointerId) return
      if (pointer?.type === 'pointerup') move(pointer)
      stopDrag.current?.()
      if (!moved) return

      const width = sidebar.getBoundingClientRect().width
      if (width === startWidth) {
        sidebar.style.setProperty('--sidebar-width', preferredWidth)
        return
      }
      sidebar.style.setProperty('--sidebar-width', `${width}px`)
      localStorage.setItem(key, String(width))
    }

    stopDrag.current = () => {
      controller.abort()
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId)
      root.classList.remove('resizing-sidebar')
      delete handle.dataset.dragging
      stopDrag.current = null
    }
    handle.setPointerCapture(pointerId)
    root.classList.add('resizing-sidebar')
    handle.dataset.dragging = ''
    window.addEventListener('pointermove', move, options)
    window.addEventListener('pointerup', finish, options)
    window.addEventListener('pointercancel', finish, options)
    window.addEventListener('blur', () => finish(), options)
    handle.addEventListener('lostpointercapture', finish, options)
    event.preventDefault()
  }

  return (
    <aside {...props} ref={panel}>
      {children}
      <div
        className={`sidebar-resize ${side}`}
        role="separator"
        aria-label={`调整${name}宽度`}
        aria-orientation="vertical"
        title={`拖动调整${name}宽度，双击恢复默认`}
        onPointerDown={start}
        onDoubleClick={() => {
          panel.current?.style.removeProperty('--sidebar-width')
          localStorage.removeItem(key)
        }}
      />
    </aside>
  )
}

export function SidebarContentViewport({ children, hidden }: { children: ReactNode; hidden?: boolean }) {
  const [scrolled, setScrolled] = useState(false)
  return (
    <div
      hidden={hidden}
      data-sidebar-content-viewport=""
      className="relative isolate flex min-h-0 flex-1 flex-col overflow-y-auto [overflow-anchor:none]"
      onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 0)}
    >
      <div
        aria-hidden
        className={`pointer-events-none sticky top-0 z-10 -mb-px h-px shrink-0 bg-line ${scrolled ? '' : 'opacity-0'}`}
      />
      {children}
    </div>
  )
}
export function SidebarSectionHeader({
  title,
  actions,
  expanded,
  onToggle,
}: {
  title: string
  actions?: ReactNode
  expanded?: boolean
  onToggle?: () => void
}) {
  return (
    <div className="section-header mt-2 flex h-8 min-w-0 shrink-0 items-center justify-between gap-1.5 px-2">
      {onToggle ? (
        <button
          className="flex min-w-0 items-center gap-1"
          aria-expanded={expanded}
          onClick={onToggle}
        >
          {expanded ? <ChevronDown /> : <ChevronRight />}
          {title}
        </button>
      ) : (
        <span>{title}</span>
      )}
      {actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
    </div>
  )
}
export function NativeChatSurface({
  working,
  children,
}: {
  working: boolean
  children: ReactNode
}) {
  return (
    <main
      data-native-chat-root="true"
      data-native-chat-working={working}
      tabIndex={-1}
      className="chat flex h-full min-h-0 min-w-0 flex-1 flex-col focus:outline-none"
    >
      {children}
    </main>
  )
}
export function NativeChatComposerPrimaryButton(props: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <Button
      variant="composer-primary"
      size="icon-round"
      className="send"
      {...props}
      onMouseDown={(e) => e.preventDefault()}
    />
  )
}
export function RightSidebarPanelCard({ children }: { children: ReactNode }) {
  return (
    <div
      data-right-sidebar-panel-card=""
      data-activity-bar-position="top"
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {children}
    </div>
  )
}
export function IconButton({
  label,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <Button className="icon-button" aria-label={label} title={label} {...props}>
      {children}
    </Button>
  )
}
export function Popover({
  close,
  children,
  className = '',
}: {
  close: () => void
  children: ReactNode
  className?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const pointer = (e: PointerEvent) => {
      if (!ref.current?.parentElement?.contains(e.target as Node)) close()
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        close()
        ref.current?.parentElement?.querySelector('button')?.focus()
      }
    }
    document.addEventListener('pointerdown', pointer)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', pointer)
      document.removeEventListener('keydown', escape)
    }
  }, [close])
  return (
    <div ref={ref} className={`popover ${className}`}>
      {children}
    </div>
  )
}
export function Avatar({
  manager,
  api,
  refresh,
  report,
  large,
}: {
  manager: Manager
  api: AgentApi
  refresh: () => Promise<void>
  report: (e: unknown) => void
  large?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const methods = api.managers
  const available = Boolean(methods?.pickAvatar && methods.clearAvatar)
  const picture = manager.avatar ? (
    <img src={manager.avatar} alt="" />
  ) : (
    <UserRound strokeWidth={1.5} />
  )
  async function change(clear: boolean) {
    setOpen(false)
    setBusy(true)
    try {
      const result = await (clear
        ? methods?.clearAvatar?.(manager.id)
        : methods?.pickAvatar?.(manager.id))
      if (result?.cancelled) return
      assertSuccess(result)
      await refresh()
    } catch (e) {
      report(e)
    } finally {
      setBusy(false)
    }
  }
  const className = `avatar ${large ? 'large' : ''}`
  return (
    <span className="avatar-wrap">
      {available ? (
        <button
          className={className}
          aria-label={`${manager.title}头像`}
          disabled={busy}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          onContextMenu={(e) => {
            e.preventDefault()
            setOpen(true)
          }}
        >
          {picture}
        </button>
      ) : (
        <span className={className} aria-label={`${manager.title}头像`}>
          {picture}
        </span>
      )}
      {open && (
        <Popover close={() => setOpen(false)}>
          <button onClick={() => void change(false)}>更换头像</button>
          <button onClick={() => void change(true)}>恢复默认</button>
        </Popover>
      )}
    </span>
  )
}
