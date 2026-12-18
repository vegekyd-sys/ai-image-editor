import { render, act, cleanup, fireEvent } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import ProjectEntryPreview from '@/components/ProjectEntryPreview'

afterEach(cleanup)
describe('early project media handoff', () => {
  it('retires the original poster as soon as another snapshot is selected', async () => {
    const { container, rerender } = render(<>
      <div data-project-canvas="project" data-canvas-snapshot="linked" data-canvas-ready="false" />
      <ProjectEntryPreview projectId="project" snapshotId="linked" imageUrl="/poster.jpg" />
    </>)
    expect(container.querySelector('[data-project-entry-preview]')).not.toBeNull()
    await act(async () => rerender(<>
      <div data-project-canvas="project" data-canvas-snapshot="another" data-canvas-ready="false" />
      <ProjectEntryPreview projectId="project" snapshotId="linked" imageUrl="/poster.jpg" />
    </>))
    expect(container.querySelector('[data-project-entry-preview]')).toBeNull()
  })

  it('holds the actual preview through loading and retires only for the matching decoded canvas', () => {
    const { container } = render(<><div data-project-canvas="other" data-canvas-ready="true" /><ProjectEntryPreview projectId="project" imageUrl="https://media.example/poster.jpg" /></>)
    expect(container.querySelector('img')?.getAttribute('src')).toContain('poster.jpg')
    act(() => { document.dispatchEvent(new Event('makaron:canvas-ready')) })
    expect(container.querySelector('#ssr-skeleton')).not.toBeNull()
    const canvas = document.createElement('div')
    canvas.dataset.projectCanvas = 'project'; canvas.dataset.canvasReady = 'false'
    document.body.appendChild(canvas)
    act(() => { document.dispatchEvent(new Event('makaron:canvas-ready')) })
    expect(canvas.querySelector('#ssr-skeleton')).not.toBeNull()
    expect(canvas.querySelector('#ssr-skeleton')?.parentElement).toBe(canvas)
    expect(canvas.querySelector('#ssr-skeleton')?.classList.contains('overflow-hidden')).toBe(true)
    expect(canvas.querySelector('#ssr-skeleton')?.classList.contains('fixed')).toBe(false)
    act(() => { canvas.dataset.canvasReady = 'true'; document.dispatchEvent(new Event('makaron:canvas-ready')) })
    expect(container.querySelector('#ssr-skeleton')).toBeNull()
    canvas.remove()
  })

  it('moves the cover into a late-mounted canvas before its media is ready', async () => {
    const { container } = render(<ProjectEntryPreview projectId="late" imageUrl="https://media.example/poster.jpg" />)
    expect(container.querySelector('#ssr-skeleton')?.classList.contains('fixed')).toBe(true)
    const canvas = document.createElement('div')
    canvas.dataset.projectCanvas = 'late'
    canvas.dataset.canvasReady = 'false'
    await act(async () => { document.body.appendChild(canvas) })
    expect(canvas.querySelector('#ssr-skeleton')?.parentElement).toBe(canvas)
    expect(container.querySelector('#ssr-skeleton')).toBeNull()
    canvas.remove()
  })

  it('does not re-cover a ready canvas when the outer navigation boundary remounts', () => {
    const { container } = render(<><div data-project-canvas="project" data-canvas-ready="true" /><ProjectEntryPreview projectId="project" imageUrl="https://media.example/poster.jpg" /></>)
    expect(container.querySelector('#ssr-skeleton')).toBeNull()
  })

  it('keeps the next project preview when navigation reuses the component', () => {
    const canvas = document.createElement('div')
    canvas.dataset.projectCanvas = 'project'; canvas.dataset.canvasReady = 'true'
    document.body.appendChild(canvas)
    const { container, rerender } = render(<ProjectEntryPreview projectId="project" imageUrl="https://media.example/first.jpg" />)
    expect(container.querySelector('#ssr-skeleton')).toBeNull()
    rerender(<ProjectEntryPreview projectId="next" imageUrl="https://media.example/next.jpg" />)
    expect(container.querySelector('img')?.getAttribute('src')).toContain('next.jpg')
    canvas.remove()
  })

  it('loads the selected video range before the editor without placeholder imagery', () => {
    const { container } = render(<ProjectEntryPreview projectId="project" imageUrl={null} videoUrl="https://media.example/movie.mp4#t=8,15" />)
    const video = container.querySelector('video')!
    expect(video.getAttribute('src')).toContain('#t=8,15')
    expect(video.preload).toBe('auto')
    expect(video.crossOrigin).toBe('anonymous')
    expect(container.querySelector('img')).toBeNull()
  })

  it('falls back once to the same proxy as the canvas while retaining the selected range', () => {
    const { container } = render(<ProjectEntryPreview projectId="project" imageUrl={null} videoUrl="https://media.example/movie.mp4#t=8,15" />)
    const video = container.querySelector('video')!
    fireEvent.error(video)
    const fallback = video.getAttribute('src')!
    expect(fallback).toBe('/api/proxy-video?url=https%3A%2F%2Fmedia.example%2Fmovie.mp4#t=8,15')
    fireEvent.error(video)
    expect(video.getAttribute('src')).toBe(fallback)
  })

  it('plays a published Lambda output directly without CORS or proxy fallback', () => {
    const object = 'remotionlambda-useast1-abcdefghij/renders/abcdefghij/out.mp4'
    const url = `https://s3.us-east-1.amazonaws.com/${object}#t=8,15`
    const { container } = render(<ProjectEntryPreview projectId="project" imageUrl={null} videoUrl={url}
      videoTaskId="remotion-export-12345678-1234-1234-1234-123456789abc" videoPath={`s3://${object}`} />)
    const video = container.querySelector('video')!
    expect(video.hasAttribute('crossorigin')).toBe(false)
    fireEvent.error(video)
    expect(video.getAttribute('src')).toBe(url)
  })
})
