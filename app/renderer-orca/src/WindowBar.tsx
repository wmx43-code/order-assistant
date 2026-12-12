import { useEffect, useLayoutEffect, useState } from 'react'
import { ArrowDownToLine, ChevronLeft, ChevronRight, LoaderCircle, RotateCw } from 'lucide-react'
import type { AgentApi, UpdateStatus } from './api'
import type { Workbench } from './useWorkbench'
import { IconButton } from './Shell'

type Visit = { root: string; task: string; skills: boolean }
type Trail = { pages: Visit[]; index: number }

export function visit(trail: Trail, page: Visit): Trail {
  // Skills can be opened before the first list of sessions has finished loading.
  if (page.root && trail.pages[trail.index]?.root === '') {
    trail = { ...trail, pages: trail.pages.map(p => p.root ? p : { ...p, root: page.root }) }
  }
  const current = trail.pages[trail.index]
  if (current?.root === page.root && current.task === page.task && current.skills === page.skills) return trail
  const pages = [...trail.pages.slice(0, trail.index + 1), page].slice(-100)
  return { pages, index: pages.length - 1 }
}

export function UpdateButton({ w, update }: { w: Workbench; update?: UpdateStatus | null }) {
  const [starting, setStarting] = useState(false)
  if (!update?.hasUpdate || !update.latestVersion || !update.downloadUrl || !w.api.updater?.updateAndRestart) return null
  const { stage, latestVersion, error } = update
  const busy = starting || ['checking', 'downloading', 'verifying', 'installing'].includes(stage || '')
  const retry = !busy && (stage === 'error' || (stage === 'ready' && !!error))
  const Icon = busy ? LoaderCircle : retry || stage === 'ready' ? RotateCw : ArrowDownToLine
  const text = stage === 'downloading' ? `下载中 ${update.percent || 0}%`
    : stage === 'verifying' ? '正在校验'
    : stage === 'installing' ? '正在重启'
    : busy ? '准备更新'
    : retry ? '重试更新'
    : stage === 'ready' ? '重启更新'
    : `更新至 v${latestVersion}`
  const start = w.api.updater.updateAndRestart
  return <button type="button" className="window-update" disabled={busy} aria-live="polite"
    title={error || `下载 v${latestVersion} 并自动重启安装`}
    onClick={async () => {
      if (busy) return
      setStarting(true)
      try {
        const result = await start()
        if (result.mode === 'open-file') w.setNotice('已打开安装包，请手动完成更新。')
      } catch (err) { w.report(err) }
      finally { setStarting(false) }
    }}>
    <Icon className={busy ? 'animate-spin' : ''} aria-hidden="true" />{text}
  </button>
}

export function WindowBar({ bar, w, dark, skills, showSkills, update }: {
  bar: NonNullable<AgentApi['windowBar']>
  w: Workbench
  update?: UpdateStatus | null
  dark: boolean
  skills: boolean
  showSkills: (value: boolean) => void
}) {
  const [trail, setTrail] = useState<Trail>({ pages: [], index: -1 })
  const root = w.rootId, task = w.selected === root ? '' : w.selected
  useLayoutEffect(() => {
    setTrail(old => visit(old, { root, task, skills }))
  }, [root, task, skills])
  useLayoutEffect(() => {
    if (bar.platform === 'win32') void bar.theme(dark).catch(w.report)
  }, [bar, dark, w.report])

  function find(direction: number) {
    for (let i = trail.index + direction; i >= 0 && i < trail.pages.length; i += direction) {
      const page = trail.pages[i]
      if ((!page.root && w.sessions.length) || (page.root && !w.sessions.some(s => s.id === page.root))) continue
      if (page.task && !w.sessions.some(s => s.id === page.task && s.parentId === page.root)) continue
      if (page.root !== root || page.task !== task || page.skills !== skills) return i
    }
    return -1
  }
  const back = find(-1), forward = find(1)
  function go(index: number) {
    const page = trail.pages[index]
    if (!page) return
    setTrail({ ...trail, index })
    showSkills(page.skills)
    // Preserve the manager's scope. Navigation never replays an approval or a task.
    if (page.root !== root || page.task !== task) w.select(page.root, page.task)
  }

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.repeat || document.querySelector('dialog[open]')) return
      if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable]')) return
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && ['ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault()
        go(e.key === 'ArrowLeft' ? back : forward)
      }
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  })
  return (
    <header className="window-bar" data-platform={bar.platform} aria-label="窗口标题栏">
      <IconButton label="后退" disabled={back < 0} onClick={() => go(back)}><ChevronLeft /></IconButton>
      <IconButton label="前进" disabled={forward < 0} onClick={() => go(forward)}><ChevronRight /></IconButton>
      <UpdateButton w={w} update={update} />
    </header>
  )
}
