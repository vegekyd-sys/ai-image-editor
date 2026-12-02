import { NextRequest, NextResponse } from 'next/server'
import { ProjectEntryReadError, readProjectEntry } from '@/lib/editor/project-entry.server'

const responseHeaders = { 'Cache-Control': 'private, no-store' }

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
    return NextResponse.json({ error: 'invalid_project_id' }, { status: 400, headers: responseHeaders })
  }

  const deadline = AbortSignal.timeout(12_000)
  try {
    const entry = await readProjectEntry(id, AbortSignal.any([request.signal, deadline]))
    if (!entry) return NextResponse.json({ error: 'project_not_found' }, { status: 404, headers: responseHeaders })
    // Stream the serialized data so large histories can exceed Vercel's buffered response limit.
    const body = new Blob([JSON.stringify(entry)], { type: 'application/json' })
    return new Response(body.stream(), { headers: { ...responseHeaders, 'Content-Type': body.type } })
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499, headers: responseHeaders })
    const resource = error instanceof ProjectEntryReadError ? error.resource : undefined
    console.error('[project-load] entry read failed', { projectId: id, resource, error })
    const status = deadline.aborted ? 504 : 503
    return NextResponse.json({ error: 'project_read_failed', resource }, { status, headers: responseHeaders })
  }
}
