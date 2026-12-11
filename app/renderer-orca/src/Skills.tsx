import { useEffect, useState } from 'react'
import { ChevronRight, FileText, PanelLeft } from 'lucide-react'
import type { AgentApi, SkillDetail, SkillRole, SkillSummary } from './api'
import { errorText } from './api'
import { Markdown } from './Chat'
import { IconButton, SidebarContentViewport, SidebarSectionHeader } from './Shell'

const roleLabels: Record<SkillRole, string> = {
  shipper: '发货员',
  meishu: '美术',
  kefu: '客服',
  manager: '管家',
}

type Result<T> = { data: T; error?: never } | { data?: never; error: string }

export function useSkills(api: AgentApi['skills'], active: boolean) {
  const [catalog, setCatalog] = useState<Result<SkillSummary[]>>()
  const [selected, select] = useState('')
  const [detail, setDetail] = useState<Result<SkillDetail> & { name: string }>()

  useEffect(() => {
    if (!api || !active) return
    let live = true
    void api.list().then(data => {
      if (live) setCatalog({ data })
    }).catch(error => {
      if (live) setCatalog({ error: errorText(error) })
    })
    return () => { live = false }
  }, [api, active])

  useEffect(() => {
    if (!api || !active || !selected) return
    let live = true
    void api.read(selected).then(data => {
      if (live) setDetail({ name: selected, data })
    }).catch(error => {
      if (live) setDetail({ name: selected, error: errorText(error) })
    })
    return () => { live = false }
  }, [api, active, selected])

  return {
    catalog, selected, select,
    detail: detail?.name === selected ? detail : undefined,
  }
}

type SkillsState = ReturnType<typeof useSkills>

export function SkillList({ skills, query }: { skills: SkillsState; query: string }) {
  const needle = query.trim().toLowerCase()
  const matches = skills.catalog?.data?.filter(skill =>
    [skill.name, skill.title, roleLabels[skill.role], skill.description]
      .some(text => text.toLowerCase().includes(needle)),
  )
  return (
    <SidebarContentViewport>
      {Object.entries(roleLabels).map(([role, label]) => {
        const group = matches?.filter(skill => skill.role === role)
        if (!group?.length) return null
        return <section key={role} className="skill-group" aria-label={label}>
          <SidebarSectionHeader title={label} />
          <div className="nav-rows">
            {group.map(skill => <button
              type="button"
              key={skill.name}
              className={`nav-row skill-row ${skills.selected === skill.name ? 'selected' : ''}`}
              aria-current={skills.selected === skill.name ? 'true' : undefined}
              onClick={() => skills.select(skill.name)}
              title={skill.description}
            >
              <FileText aria-hidden="true" />
              <span className="row-body">
                <strong>{skill.title}</strong>
                <small>{skill.description}</small>
              </span>
            </button>)}
          </div>
        </section>
      })}
      {skills.catalog?.error && <p className="nav-empty error" role="alert">{skills.catalog.error}</p>}
      {!skills.catalog && <p className="nav-empty" role="status">正在加载技能…</p>}
      {matches?.length === 0 && <p className="nav-empty">{needle ? '没有匹配的技能' : '暂无技能'}</p>}
    </SidebarContentViewport>
  )
}

export function SkillView({ skills, toggleSidebar }: { skills: SkillsState; toggleSidebar: () => void }) {
  const skill = skills.detail?.data
  return <main className="skills-view" aria-label="技能详情">
    <header className="titlebar">
      <IconButton label="切换左栏" onClick={toggleSidebar}><PanelLeft /></IconButton>
      <span className="divider" />
      <span className="crumb">技能</span>
      {skill && <><ChevronRight /><strong>{roleLabels[skill.role]}</strong></>}
    </header>
    <div className="skill-scroll" key={skills.selected}>
      {skill ? (
        <article className="skill-document">
          <header>
            <h1>{skill.title}</h1>
            <code className="skill-name">{skill.name}</code>
            <p>{skill.description}</p>
          </header>
          <section>
            <h2>触发方式</h2>
            <p>在{roleLabels[skill.role]}对话中明确提出对应的业务请求。</p>
            {skill.panelTrigger && <p>{skill.panelTrigger}</p>}
          </section>
          <section>
            <h2>步骤与确认</h2>
            <Markdown text={skill.instructions.replace(/^# [^\r\n]+(?:\r?\n)*/, '')} />
          </section>
          <section>
            <h2>可用工具</h2>
            <ul className="skill-tools">
              {skill.tools.map(tool => <li key={tool}><code>{tool}</code></li>)}
            </ul>
          </section>
        </article>
      ) : (
        <p className={`skill-placeholder ${skills.detail?.error ? 'error' : ''}`} role={skills.detail?.error ? 'alert' : 'status'}>
          {skills.detail?.error || (skills.selected ? '正在加载技能…' : '从左侧选择一个技能')}
        </p>
      )}
    </div>
  </main>
}
