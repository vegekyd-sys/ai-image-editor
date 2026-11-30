'use client'
import { useState } from 'react'
import { useLocale } from '@/lib/i18n'

export default function AudioFilePicker({
  projectId,
  onFile,
  onError,
  subtitle = false,
  disabled = false,
}: {
  projectId: string
  onFile: (url: string, title: string, duration: number) => void
  onError: (message: string) => void
  subtitle?: boolean
  disabled?: boolean
}) {
  const { t } = useLocale()
  const [uploading, setUploading] = useState(false)
  async function upload(file: File) {
    setUploading(true)
    try {
      if (file.size > (subtitle ? 8 : 90) * 1_000_000) throw Error(t('audioStudio.fileLimit'))
      let seconds = 0
      if (!subtitle) {
        const local = URL.createObjectURL(file)
        try {
          seconds = await new Promise<number>((resolve, reject) => {
            const a = new Audio()
            const timer = setTimeout(() => {
              a.removeAttribute('src')
              reject(Error(t('audioStudio.failed')))
            }, 12000)
            a.onloadedmetadata = () => {
              clearTimeout(timer)
              resolve(a.duration)
            }
            a.onerror = () => {
              clearTimeout(timer)
              reject(Error(t('audioStudio.failed')))
            }
            a.src = local
          })
        } finally {
          URL.revokeObjectURL(local)
        }
        if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 360)
          throw Error(t('audioStudio.fileLimit'))
      }
      const contentType = subtitle
        ? 'text/plain'
        : file.name.toLowerCase().endsWith('.wav')
          ? 'audio/wav'
          : 'audio/mpeg'
      const signed = await fetch('/api/storage/upload-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId, filename: file.name, contentType, uploadKind: 'audio' }),
      })
      if (!signed.ok) throw Error(t('audioStudio.failed'))
      const { uploadUrl, publicUrl, token } = await signed.json()
      const put = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': contentType },
        body: file,
      })
      if (!put.ok) throw Error(t('audioStudio.failed'))
      onFile(publicUrl, file.name, seconds)
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setUploading(false)
    }
  }
  return (
    <label>
      {t(uploading ? 'audioStudio.working' : subtitle ? 'audioStudio.uploadSrt' : 'audioStudio.uploadAudio')}
      <input
        type="file"
        disabled={uploading || disabled}
        accept={subtitle ? '.srt' : '.wav,.mp3'}
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) void upload(f)
        }}
      />
    </label>
  )
}
