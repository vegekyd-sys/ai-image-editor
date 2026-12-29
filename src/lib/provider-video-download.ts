/** An expired provider URL can return an XML error document even for a successful task. */
export async function downloadProviderVideo(url: string): Promise<Uint8Array> {
  const response = await fetch(url)
  const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
  if (!response.ok || type?.startsWith('text/') || type?.includes('json') || type?.includes('xml')) {
    throw new Error(`Video download unavailable (HTTP ${response.status})`)
  }
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (!bytes.length) throw new Error('Empty video download')
  return bytes
}
