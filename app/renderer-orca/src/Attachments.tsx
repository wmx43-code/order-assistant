import { useEffect, useState } from 'react'
import { FileText, Image as ImageIcon, X } from 'lucide-react'
import type { Attachment, AttachmentApi } from './api'
import type { ImagePreview } from './Cards'

export const maxAttachments = 10

export async function saveFile(api: AttachmentApi, file: File) {
  if (file.size > 20 * 1024 * 1024) throw Error(`${file.name} 超过单个附件 20 MB 的上限`)
  const dataBase64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const url = String(reader.result)
      resolve(url.slice(url.indexOf(',') + 1))
    }
    reader.onerror = () => reject(reader.error || Error(`无法读取 ${file.name}`))
    reader.readAsDataURL(file)
  })
  return api.save({ name: file.name, mime: file.type || 'application/octet-stream', dataBase64 })
}

function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Number((bytes / 1024).toFixed(1))} KB`
  return `${Number((bytes / (1024 * 1024)).toFixed(1))} MB`
}

export function AttachmentCard({ file, api, remove, zoom }: {
  file: Attachment
  api?: AttachmentApi
  remove?: () => void
  zoom: (image: ImagePreview) => void
}) {
  const [preview, setPreview] = useState<string | null>(null)
  useEffect(() => {
    if (file.kind !== 'image' || !api) return
    let active = true
    void api.preview(file.id).then((src) => {
      if (active && src?.startsWith('data:image/')) setPreview(src)
    }).catch(() => { /* The file name remains available if the preview is missing. */ })
    return () => { active = false }
  }, [api, file.id, file.kind])
  return <div className="attachment-card" title={file.name}>
    {preview ? <button type="button" className="attachment-thumb" aria-label={`预览 ${file.name}`}
      onClick={() => zoom({ src: preview, title: file.name })}><img src={preview} alt="" /></button>
      : <span className="attachment-icon">{file.kind === 'image' ? <ImageIcon /> : <FileText />}</span>}
    <span className="attachment-info"><span>{file.name}</span>
      {typeof file.size === 'number' && <small>{fileSize(file.size)}</small>}
    </span>
    {remove && <button type="button" className="attachment-remove" aria-label={`移除 ${file.name}`} onClick={remove}><X /></button>}
  </div>
}
