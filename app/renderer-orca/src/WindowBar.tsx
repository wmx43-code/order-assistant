import { useEffect, useLayoutEffect, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { AgentApi } from './api'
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

export function WindowBar({ bar, w, dark, skills, showSkills }: {
  bar: NonNullable<AgentApi['windowBar']>
  w: Workbench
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
    </header>
  )
}
