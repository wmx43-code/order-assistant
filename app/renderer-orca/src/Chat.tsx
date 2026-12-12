import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Brain,
  Check,
  ChevronDown,
  CircleStop,
  Copy,
  Cpu,
  Layers3,
  MessageSquare,
  Plus,
  ShieldCheck,
  Sparkles,
  Store,
} from 'lucide-react'
import './markdown.js'
import { NativeChatComposerPrimaryButton, Popover, IconButton } from './Shell'
import type { ChatLine, Workbench } from './useWorkbench'
import { approval, BatchChecks, ImageDialog, RichCard } from './Cards'
import type { CardRenderers, ImagePreview } from './Cards'
import { groupChatTurns } from './chatGroups'
import { ActivityTurnView, OrderTurnView } from './ChatActivity'
import { KefuThreadView } from './KefuThreadView'
import { AttachmentCard, maxAttachments, saveFile } from './Attachments'
import { Review } from './Review'
import type { Attachment, PermissionMode } from './api'
import { label } from './api'

declare global {
  interface Window {
    OrderAssistant: { renderMarkdown(text: string): DocumentFragment; ToolRenderers: CardRenderers }
  }
}
export function Markdown({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.replaceChildren(window.OrderAssistant.renderMarkdown(text))
  }, [text])
  return <div className="markdown" ref={ref} />
}
import { roleIcons } from './roles'

const QUICK_PROMPTS = [
  {
    title: '查看订单在店小秘的状态',
    sub: '查询所选 AdsPower 环境中各张 Etsy 订单页上订单的店小秘状态',
    text: '看看 ADS 里这些订单在店小秘分别是什么状态',
  },
  {
    title: '整理某个文件夹里的文件',
    sub: '查看目录内容并按需执行整理（写操作会先请你确认）',
    text: '帮我查看桌面文件夹里的文件并整理一下',
  },
  {
    title: '打开网页并截张图看看',
    sub: '查看浏览器标签页、页面快照或截图（网页操作需你确认）',
    text: '帮我打开网页并截张图看看',
  },
  {
    title: '普通聊天或起草买家回复',
    sub: '不调用工具直接交流，或帮你润色英文客服邮件',
    text: '帮我用温和礼貌的英文拟一封回复 Etsy 买家的定制确认邮件',
  },
]
const permissionModes = [
  { id: 'ask', label: '请求批准', detail: '执行敏感操作前询问' },
  { id: 'acceptEdits', label: '接受编辑', detail: '自动允许工作区内的文件编辑' },
  { id: 'auto', label: '替我批准', detail: '主进程尚未支持' },
  { id: 'full-access', label: '完全访问', detail: '主进程尚未支持' },
]
type Draft = { text: string; files: Attachment[] }
const emptyDraft: Draft = { text: '', files: [] }

export function Chat({ w }: { w: Workbench }) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({}),
    [importing, setImporting] = useState<Record<string, number>>({}),
    [dragging, setDragging] = useState(false),
    [menu, setMenu] = useState('')
  const [image, zoom] = useState<ImagePreview>(),
    [jump, setJump] = useState(false)
  const review = w.shop && approval(w.messages, w.active)
  const isKefuThread = Boolean(w.active?.taskParentId && w.active.shopRole === 'kefu' && w.active.taskMeta?.kind === 'kefu-thread')
  const { etsyRows, regularRows } = useMemo(() => {
    if (!isKefuThread) return { etsyRows: [] as ChatLine[], regularRows: w.messages }
    const etsy: ChatLine[] = []
    const rest: ChatLine[] = []
    for (const row of w.messages) {
      if (row.kefuMessage) etsy.push(row)
      else rest.push(row)
    }
    return { etsyRows: etsy, regularRows: rest }
  }, [isKefuThread, w.messages])
  const turns = useMemo(() => groupChatTurns(regularRows, w.working), [regularRows, w.working])
  const scroller = useRef<HTMLDivElement>(null),
    follow = useRef(true),
    input = useRef<HTMLTextAreaElement>(null)
  const mode = w.settings.permissions?.mode || 'ask',
    model = w.models.find((m) => m.id === w.active?.modelId)
  const efforts = model?.efforts || []
  const currentEffort = efforts.find((option) => option.id === w.active?.effort)
    || efforts.find((option) => option.id === model?.defaultEffort)
  const supportsEffort = !!w.api.setSessionEffort && efforts.length > 0
  const { text: draft, files } = drafts[w.selected] || emptyDraft
  const WelcomeIcon = w.activeRole ? roleIcons[w.activeRole.icon] : w.shop ? Store : MessageSquare
  const prompts = w.activeRole?.id === 'kefu' ? [QUICK_PROMPTS[3]] : w.activeRole?.id === 'meishu' ? [
    { title: '讨论新品设计', sub: '结合本店产品和现有库存', text: '我想结合店里现有产品设计一款新品。' },
  ] : QUICK_PROMPTS
  const title = w.activeRole?.name || w.manager?.title || (w.shop && label(w.shop)) || w.active?.title || '订单助手'
  const loadingFiles = !!importing[w.selected]
  function changeDraft(id: string, apply: (current: Draft) => Draft) {
    setDrafts((old) => ({ ...old, [id]: apply(old[id] || emptyDraft) }))
  }
  function setDraft(text: string) {
    changeDraft(w.selected, (current) => ({ ...current, text }))
  }
  async function importFiles(localFiles?: File[]) {
    const api = w.api.attachments
    if (!api) { w.setNotice('附件功能未就绪'); return }
    const id = w.selected
    function append(added: Attachment[]) {
      changeDraft(id, (current) => ({ ...current, files: [...new Map(
        [...current.files, ...added].map((file) => [file.id, file]),
      ).values()] }))
    }
    setImporting((old) => ({ ...old, [id]: (old[id] || 0) + 1 }))
    try {
      if (localFiles) {
        for (const file of localFiles) {
          try {
            const saved = await saveFile(api, file)
            append(Array.isArray(saved) ? saved : [saved])
          } catch (error) {
            w.report(error)
          }
        }
      } else append(await api.pick())
    } catch (error) {
      w.report(error)
    } finally {
      setImporting((old) => ({ ...old, [id]: old[id] - 1 }))
    }
  }
  useEffect(() => {
    setMenu('')
    zoom(undefined)
    setJump(false)
    setDragging(false)
    follow.current = true
    scroller.current?.scrollTo(0, scroller.current.scrollHeight)
  }, [w.selected])
  useEffect(() => {
    if (follow.current && scroller.current)
      scroller.current.scrollTop = scroller.current.scrollHeight
  }, [w.messages])
  async function submit(text = draft.trim()) {
    if ((!text && !files.length) || loadingFiles || w.working || (w.selected && !w.historyReady) || !w.ready) return
    if (files.length > maxAttachments) {
      w.setNotice(`每条消息最多发送 ${maxAttachments} 个附件，请移除多余的附件`)
      return
    }
    let id = w.selected
    follow.current = true
    try {
      const accepted = await w.send(text, files, (createdId) => {
        const previousId = id
        id = createdId
        setDrafts((old) => ({ ...old, [previousId]: emptyDraft, [createdId]: old[previousId] || emptyDraft }))
      })
      if (!accepted) return
      changeDraft(id, (current) => ({
        text: current.text === draft ? '' : current.text,
        files: current.files.filter((file) => !files.includes(file)),
      }))
      if (
        w.active &&
        !w.active.shop &&
        w.active.role !== 'manager' &&
        !w.messages.length &&
        (!w.active.title || w.active.title === '新对话')
      ) {
        await w.api.renameSession?.(id, (text || files[0].name).slice(0, 28))
        await w.refresh()
      }
    } catch (e) {
      w.report(e)
    }
  }
  async function permission(value: PermissionMode) {
    setMenu('')
    try {
      const current = await w.api.getSettings()
      w.setSettings(
        await w.api.saveSettings({
          permissions: { allow: [], deny: [], ...current.permissions, mode: value },
        }),
      )
    } catch (e) {
      w.report(e)
    }
  }
  return (
    <>
      <div
        className="transcript"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget
          const distanceFromEnd = el.scrollHeight - el.clientHeight - el.scrollTop
          follow.current = distanceFromEnd < 80
          setJump(distanceFromEnd > 1)
        }}
      >
        {!w.messages.length && !isKefuThread ? (
          <div className="welcome">
            <span className="welcome-icon"><WelcomeIcon /></span>
            <h1>{title}</h1>
            <p>{w.active ? '有什么需要一起处理？' : '创建一个管家或对话，开始处理订单。'}</p>
            <div className="suggestions">
              {prompts.map((prompt) => (
                <button
                  type="button"
                  key={prompt.title}
                  disabled={!w.ready || (!!w.selected && !w.historyReady) || w.working}
                  onClick={() => void submit(prompt.text)}
                >
                  <span>{prompt.title}</span>
                  <small>{prompt.sub}</small>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="message-list">
            {isKefuThread && <KefuThreadView w={w} etsyRows={etsyRows} zoom={zoom} />}
            {(() => {
              const fillDraft = (text: string) => {
                setDraft(text)
                input.current?.focus()
              }
              const renderRow = (row: ChatLine) =>
                row.review ? <Review key={row.id} state={row.review} w={w} /> : row.work || row.permission ? (
                  <RichCard
                    key={row.id}
                    row={row}
                    w={w}
                    fill={fillDraft}
                    zoom={zoom}
                  />
                ) : row.role === 'notice' && row.kind === 'compacted' ? (
                  <div key={row.id} className="compaction-notice" role="separator" aria-label={row.text}>
                    {row.text}
                  </div>
                ) : (
                  <article key={row.id} className={`message ${row.role}`}>
                    {row.role === 'assistant' && (
                      <div className="speaker">
                        <Sparkles />
                        {title}
                      </div>
                    )}
                    {row.shopReceipt ? (
                      <button
                        className="receipt"
                        disabled={!!row.shopReceipt.childId && !w.sessions.some(s => s.id === row.shopReceipt?.childId)}
                        onClick={() => {
                          if (row.shopReceipt?.childId) w.select(row.shopReceipt.childId)
                          else if (row.shopReceipt?.shop) void w.selectShop(row.shopReceipt.shop).catch(w.report)
                        }}
                      >
                        <Store />
                        {row.text || row.shopReceipt.summary || row.shopReceipt.error}
                        <ArrowUpRight />
                      </button>
                    ) : (
                      <>
                        {row.text && <Markdown text={row.text} />}
                        {!!row.attachments?.length && <div className="attachment-list" aria-label="消息附件">
                          {row.attachments.map((file) => <AttachmentCard key={file.id} file={file} api={w.api.attachments} zoom={zoom} />)}
                        </div>}
                        {row.role === 'assistant' &&
                          row.text?.includes('申请前核对（ADS vs 店小秘）') && (
                            <BatchChecks
                              text={row.text}
                              timestamp={/Etsy 本地快照时间：([^。\n]+)/.exec(row.text)?.[1]}
                            />
                          )}
                      </>
                    )}
                    {row.role === 'assistant' && row.text && (
                      <IconButton
                        label="复制回复"
                        onClick={() =>
                          void navigator.clipboard.writeText(row.text || '').catch(w.report)
                        }
                      >
                        <Copy />
                      </IconButton>
                    )}
                  </article>
                )

              const latestTurnForOrder = new Map<string, number>()
              turns.forEach((item, idx) => {
                if (item.kind === 'turn' && item.mode === 'orders') {
                  for (const o of item.orders) latestTurnForOrder.set(o.orderId, idx)
                }
              })
              return turns.map((item, idx) => {
                if (item.kind === 'standalone') return renderRow(item.row)
                const activeOrderIds =
                  item.mode === 'orders'
                    ? new Set(item.orders.filter((o) => latestTurnForOrder.get(o.orderId) === idx).map((o) => o.orderId))
                    : undefined
                return (
                  <Fragment key={item.id}>
                    {item.user && renderRow(item.user)}
                    {item.mode === 'orders' ? (
                      <OrderTurnView
                        turn={item}
                        activeOrderIds={activeOrderIds}
                        title={title}
                        w={w}
                        fill={fillDraft}
                        zoom={zoom}
                        Markdown={Markdown}
                        renderRow={renderRow}
                      />
                    ) : item.mode === 'activity' ? (
                      <ActivityTurnView
                        turn={item}
                        w={w}
                        fill={fillDraft}
                        zoom={zoom}
                        Markdown={Markdown}
                        renderRow={renderRow}
                      />
                    ) : (
                      item.rows.map((row) => renderRow(row))
                    )}
                  </Fragment>
                )
              })
            })()}
          </div>
        )}
      </div>
      {image && <ImageDialog image={image} close={() => zoom(undefined)} />}
      <div className="composer-wrap relative">
        <button
          type="button"
          className="jump-to-end"
          title="回到最新消息"
          aria-label="回到最新消息"
          aria-hidden={!jump}
          disabled={!jump}
          onClick={() => scroller.current?.scrollTo({
            top: scroller.current.scrollHeight,
            behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
          })}
        >
          <ArrowDown aria-hidden="true" />
        </button>
        {review && !w.working && w.historyReady && (
          <section className="order-approval" aria-label="订单操作确认">
            <strong>{review.title}</strong>
            {'logistics' in review && review.logistics && <p>物流：{review.logistics}</p>}
            <button
              className="primary"
              onClick={() => void w.send(review.reply).catch(w.report)}
            >
              {review.title}
            </button>
            <button onClick={() => input.current?.focus()}>填写修改意见</button>
            <button onClick={() => void w.send('取消').catch(w.report)}>取消流程</button>
          </section>
        )}
        <div className={`composer${dragging ? ' dragging-files' : ''}`} data-native-chat-composer-scope={w.selected}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes('Files')) return
            e.preventDefault()
            e.dataTransfer.dropEffect = 'copy'
            setDragging(true)
          }}
          onDragLeave={(e) => {
            if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDragging(false)
          }}
          onDrop={(e) => {
            setDragging(false)
            if (!e.dataTransfer.types.includes('Files')) return
            e.preventDefault()
            void importFiles(Array.from(e.dataTransfer.files))
          }}>
          {dragging && <div className="attachment-drop">松开以添加附件</div>}
          {!!files.length && <div className="attachment-list" aria-label="待发送附件">
            {files.map((file) => <AttachmentCard key={file.id} file={file} api={w.api.attachments} zoom={zoom}
              remove={() => changeDraft(w.selected, (current) => ({ ...current, files: current.files.filter((f) => f.id !== file.id) }))} />)}
          </div>}
          {loadingFiles && <small role="status" className="attachment-loading">正在添加附件…</small>}
          <textarea
            ref={input}
            data-native-chat-prompt-editor=""
            aria-label="消息"
            placeholder={isKefuThread ? `让 AI 结合与 ${w.active?.title || '买家'} 的完整聊天记录拟稿、改写或查单…` : `给${title}发消息…`}
            value={draft}
            maxLength={64000}
            disabled={!w.ready}
            onPaste={(e) => {
              const images = Array.from(e.clipboardData.items)
                .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
                .map((item) => item.getAsFile())
                .filter((file): file is File => file !== null)
              if (!images.length) return
              e.preventDefault()
              void importFiles(images)
            }}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing &&
                e.nativeEvent.keyCode !== 229
              ) {
                e.preventDefault()
                void submit()
              }
            }}
          />
          <div className="composer-tools">
            <IconButton label="附件" disabled={!w.ready} onClick={() => void importFiles()}>
              <Plus />
            </IconButton>
            <span className="anchor">
              <button
                className="tool-button"
                aria-label="权限模式"
                aria-expanded={menu === 'permissions'}
                onClick={() => setMenu(menu === 'permissions' ? '' : 'permissions')}
              >
                <ShieldCheck />
                <span>{permissionModes.find((m) => m.id === mode)?.label}</span>
                <ChevronDown />
              </button>
              {menu === 'permissions' && (
                <Popover className="above" close={() => setMenu('')}>
                  <strong>权限模式</strong>
                  {permissionModes.map((m) => (
                    <button
                      key={m.id}
                      disabled={!['ask', 'acceptEdits'].includes(m.id)}
                      onClick={() => void permission(m.id as PermissionMode)}
                    >
                      <span>
                        {m.label}
                        <small>{m.detail}</small>
                      </span>
                      {mode === m.id && <Check />}
                    </button>
                  ))}
                </Popover>
              )}
            </span>
            <span className="anchor">
              <button
                className="tool-button"
                aria-label="选择模型"
                aria-expanded={menu === 'models'}
                disabled={w.working || !w.active}
                onClick={() => setMenu(menu === 'models' ? '' : 'models')}
              >
                <Cpu />
                <span>{model?.label || w.active?.modelId || '选择模型'}</span>
                <ChevronDown />
              </button>
              {menu === 'models' && (
                <Popover className="above model-menu" close={() => setMenu('')}>
                  <strong>会话模型</strong>
                  {!w.models.length && <p>未检测到本地模型</p>}
                  {[...new Set(w.models.map((m) => m.cliName || m.cli || '本地模型'))].map(
                    (group) => (
                      <div key={group}>
                        <small className="group-label">{group}</small>
                        {w.models
                          .filter((m) => (m.cliName || m.cli || '本地模型') === group)
                          .map((m) => (
                            <button
                              key={m.id}
                              disabled={m.available === false}
                              title={m.reason}
                              onClick={() => {
                                setMenu('')
                                void w.api
                                  .setSessionModel(w.selected, m.id)
                                  .then(w.refresh)
                                  .catch(w.report)
                              }}
                            >
                              <span>
                                {m.label || m.id}
                                {m.available === false && <small>{m.reason || '不可用'}</small>}
                              </span>
                              {model?.id === m.id && <Check />}
                            </button>
                          ))}
                      </div>
                    ),
                  )}
                </Popover>
              )}
            </span>
            <span className="anchor" title={supportsEffort ? '思考程度' : '当前模型不支持调整思考程度'}>
              <button
                className="tool-button"
                aria-label="思考程度"
                aria-expanded={menu === 'effort'}
                disabled={!supportsEffort || !w.active || w.working}
                onClick={() => setMenu(menu === 'effort' ? '' : 'effort')}
              >
                <Brain />
                <span>{supportsEffort && currentEffort ? `思考程度 · ${currentEffort.label}` : '思考程度'}</span>
                <ChevronDown />
              </button>
              {menu === 'effort' && supportsEffort && !w.working && (
                <Popover className="above effort-menu" close={() => setMenu('')}>
                  <strong>思考程度</strong>
                  {efforts.map((option) => (
                    <button key={option.id} aria-pressed={option.id === currentEffort?.id}
                      onClick={() => {
                        setMenu('')
                        void w.api.setSessionEffort?.(w.selected, option.id).then(w.refresh).catch(w.report)
                      }}>
                      <span>{option.label}</span>
                      {option.id === currentEffort?.id && <Check />}
                    </button>
                  ))}
                </Popover>
              )}
            </span>
            <NativeChatComposerPrimaryButton
              aria-label={w.working ? '停止' : '发送'}
              disabled={!w.working && ((!draft.trim() && !files.length) || loadingFiles || !w.historyReady || !w.ready)}
              onClick={() =>
                w.working ? void w.api.stop(w.selected).catch(w.report) : void submit()
              }
            >
              {w.working ? <CircleStop /> : <ArrowUp />}
            </NativeChatComposerPrimaryButton>
          </div>
        </div>
        <div className="composer-caption">
          <Layers3 />
          {w.shop ? label(w.shop) : '订单助手工作区'}
          <span>Enter 发送 · Shift+Enter 换行</span>
        </div>
      </div>
    </>
  )
}
