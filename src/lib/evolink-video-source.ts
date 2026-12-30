// Public generation URLs only. Never turn a signed, authenticated or arbitrary URL into a public object.
export function isEvolinkVideoSource(url: string): boolean {
  return /^https:\/\/files\.evolink\.ai\/[A-Za-z0-9_-]+\/videos\/\d+\/\d+\/\d+\/[A-Za-z0-9._-]+\.mp4$/.test(url)
}
