import AudioStudio from '@/components/audio-studio/AudioStudio'

export default async function AudioStudioPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <div className="makaron-ios-page makaron-ios-page-x">
      <AudioStudio projectId={(await params).id} />
    </div>
  )
}
