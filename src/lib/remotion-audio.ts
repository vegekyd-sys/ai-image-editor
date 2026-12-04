function referencesMediaComponent(code: string, names: string): boolean {
  const mediaComponent = String.raw`(?:Remotion\.)?(?:${names})`
  if (new RegExp(String.raw`<\s*${mediaComponent}\b|React\.createElement\(\s*${mediaComponent}\b`).test(code)) {
    return true
  }

  const createElementAliases = [...code.matchAll(
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*React\.createElement\s*;?/g,
  )].map(match => match[1])

  return createElementAliases.some(alias => {
    const escapedAlias = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(String.raw`\b${escapedAlias}\(\s*${mediaComponent}\b`).test(code)
  })
}

export function remotionAudioMode(code: string): 'media' | 'html5-audio' | undefined {
  if (referencesMediaComponent(code, 'Audio|Video|OffthreadVideo')) return 'media'
  if (code.includes('Html5Audio') && referencesMediaComponent(code, 'Html5Audio')) return 'html5-audio'
}

export function hasRemotionAudioSources(code: string): boolean {
  return remotionAudioMode(code) !== undefined
}
