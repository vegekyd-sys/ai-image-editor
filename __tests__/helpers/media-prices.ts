import { readFileSync, readdirSync } from 'node:fs'
import type { MediaPrice } from '@/lib/billing/media-pricing'
import type { TokenRate } from '@/lib/billing/token-rates'

export function seededMediaPrices(): MediaPrice[] {
  const sql = ['20260903113857_media_pricing_catalog.sql', '20261217225000_muse_video_2.sql']
    .map(file => readFileSync('supabase/migrations/' + file, 'utf8')).join('\n')
  const existing: MediaPrice[] = sql.split('\n').filter(line => /^\('(video|audio):/.test(line)).map(line => {
    const values = JSON.parse(`[${line.slice(1, line.lastIndexOf(')')).replaceAll("'", '"')}]`)
    const [id, kind, model_id, resolution, operation, output_usd_per_second, input_usd_per_second, input_usd_per_image, free_image_references, markup, unfiltered_multiplier] = values
    return { id, kind, model_id, resolution, operation, output_usd_per_second, input_usd_per_second, input_usd_per_image, free_image_references, markup, unfiltered_multiplier, is_active: true, updated_at: '2026-09-03T00:00:00Z' }
  })
  const migrations = readdirSync('supabase/migrations').filter(file => /_h3_max_(reference_token|1080p)_pricing\.sql$/.test(file))
  const additions = migrations.map(migration => readFileSync('supabase/migrations/' + migration, 'utf8')).join('\n').split('\n').filter(line => line.startsWith("('video:fal-h3-max:")).map(line => {
    const [id, kind, model_id, resolution, operation, output_usd_per_second, input_usd_per_1k_tokens, free_input_tokens, input_tokens_per_image_pixel, input_tokens_per_video_second, input_tokens_per_audio_second] = JSON.parse(`[${line.slice(1, line.lastIndexOf(')')).replaceAll("'", '"')}]`)
    return { id, kind, model_id, resolution, operation, output_usd_per_second, input_usd_per_1k_tokens, free_input_tokens, input_tokens_per_image_pixel, input_tokens_per_video_second, input_tokens_per_audio_second, input_usd_per_second: 0, input_usd_per_image: 0, free_image_references: 0, markup: 2, unfiltered_multiplier: 1, is_active: true, updated_at: '2026-09-05T00:00:00Z' }
  })
  for (const price of existing.filter(row => row.model_id === 'seedance-2.5')) {
    price.output_usd_per_second = price.resolution === '480p' ? 0.138 : 0.296
    price.video_reference_usd_per_second = price.resolution === '480p' ? 0.084 : 0.180
  }
  const upscale = readFileSync('supabase/migrations/20261004110000_video_upscale_pipeline.sql', 'utf8')
    .split('\n').filter(line => line.startsWith("('video:bytedance-video-upscale:")).map(line => {
      const [id, kind, model_id, resolution, operation, output_usd_per_second] = JSON.parse(`[${line.slice(1, line.lastIndexOf(')')).replaceAll("'", '"').replaceAll(/,\./g, ',0.')}]`)
      return { id, kind, model_id, resolution, operation, output_usd_per_second, input_usd_per_second: 0, input_usd_per_image: 0, free_image_references: 0, markup: 2, unfiltered_multiplier: 1, is_active: true, updated_at: '2026-10-04T00:00:00Z' }
    })
  const kling4 = readdirSync('supabase/migrations').filter(file => file.endsWith('_kling45_evolink.sql') || file.endsWith('_kling45_fal.sql') || file.endsWith('_kling4_candidate_pricing.sql') || file.endsWith('_kling4_flash_pricing_and_retake.sql'))
    .flatMap(file => readFileSync('supabase/migrations/' + file, 'utf8').split('\n').filter(line => line.startsWith("('video:kling-4.5-evolink:") || line.startsWith("('video:kling-4.5:") || line.startsWith("('video:kling-4:") || line.startsWith("('video:kling-4-flash:")))
    .map(line => {
      const [id, kind, model_id, resolution, operation, output_usd_per_second, video_reference_usd_per_second] = JSON.parse(`[${line.slice(1, line.lastIndexOf(')')).replaceAll("'", '"')}]`)
      return { id, kind, model_id, resolution, operation, output_usd_per_second, video_reference_usd_per_second, input_usd_per_second: 0, input_usd_per_image: 0, free_image_references: 0, markup: 2, unfiltered_multiplier: 1, is_active: true, updated_at: '2026-10-22T00:00:00Z' }
    })
  for (const price of additions) if(price.id === 'video:fal-h3-max:1080p:generate') price.input_tokens_per_video_second=7459.2
  // Guarded UPDATE migrations use (resolution, old seed rate, new rate).
  for (const [suffix, model, rows] of [
    ['_google_omni_12_pricing.sql', 'google-omni', existing],
    ['_kling45_reference.sql', 'kling-4.5', kling4],
    ['_kling45_evolink_pricing.sql', 'kling-4.5-evolink', kling4],
  ] as const) {
    for (const file of readdirSync('supabase/migrations').filter(f => f.endsWith(suffix)).sort()) {
      for (const [, resolution, oldRate, newRate] of readFileSync('supabase/migrations/' + file, 'utf8').matchAll(/\('(\w+)', ([\d.]+), ([\d.]+)\)/g)) {
        for (const price of rows) if (price.model_id === model && price.resolution === resolution && price.output_usd_per_second === Number(oldRate)) price.output_usd_per_second = Number(newRate)
      }
    }
  }
  const suno = readdirSync('supabase/migrations').filter(file => file.endsWith('_suno_v6_music_pricing.sql'))
    .flatMap(file => readFileSync('supabase/migrations/' + file, 'utf8').split('\n').filter(line => line.startsWith("('audio:suno-v6:")))
    .map(line => {
      const [id, kind, model_id, resolution, operation, output_usd_per_second, input_usd_per_second, input_usd_per_image, free_image_references, markup, unfiltered_multiplier] = JSON.parse(`[${line.slice(1, line.lastIndexOf(')')).replaceAll("'", '"')}]`)
      return { id, kind, model_id, resolution, operation, output_usd_per_second, input_usd_per_second, input_usd_per_image, free_image_references, markup, unfiltered_multiplier, is_active: true, updated_at: '2026-11-06T00:00:00Z' }
    })
  const flash = readFileSync('supabase/migrations/20261113053000_seedance25_flash_pricing.sql', 'utf8')
    .split('\n').filter(line => line.startsWith("('video:seedance-2.5-flash:"))
    .map(line => {
      const [id, kind, model_id, resolution, operation, output_usd_per_second, video_reference_usd_per_second, unfiltered_multiplier] = JSON.parse(`[${line.slice(1, line.lastIndexOf(')')).replaceAll("'", '"').replaceAll(/,\./g, ',0.')}]`)
      return { id, kind, model_id, resolution, operation, output_usd_per_second, video_reference_usd_per_second, unfiltered_multiplier, input_usd_per_second: 0, input_usd_per_image: 0, free_image_references: 0, markup: 2, is_active: true, updated_at: '2026-11-13T00:00:00Z' }
    })
  const native4k = readdirSync('supabase/migrations').filter(file => file.endsWith('_seedance25_native4k_pricing.sql'))
    .flatMap(file => readFileSync('supabase/migrations/' + file, 'utf8').split('\n').filter(line => line.startsWith("('video:seedance-2.5:")))
    .map(line => {
      const [id, kind, model_id, resolution, operation, output_usd_per_second, video_reference_usd_per_second, unfiltered_multiplier] = JSON.parse(`[${line.slice(1, line.lastIndexOf(')')).replaceAll("'", '"')}]`)
      return { id, kind, model_id, resolution, operation, output_usd_per_second, video_reference_usd_per_second, unfiltered_multiplier, input_usd_per_second: 0, input_usd_per_image: 0, free_image_references: 0, markup: 2, is_active: true, updated_at: '2026-11-17T00:00:00Z' }
    })
  const magi = readFileSync('supabase/migrations/20261125170000_magi2_pricing.sql', 'utf8')
    .split('VALUES')[1].split('ON CONFLICT')[0].trim()
  const [id, kind, model_id, resolution, operation, output_usd_per_second] = JSON.parse(`[${magi.slice(1, -1).replaceAll("'", '"')}]`)
  const magi2 = { id, kind, model_id, resolution, operation, output_usd_per_second, input_usd_per_second: 0, input_usd_per_image: 0,
    free_image_references: 0, markup: 2, unfiltered_multiplier: 1, is_active: true, updated_at: '2026-11-25T17:00:00Z' } satisfies MediaPrice
  const magi25Values = readFileSync('supabase/migrations/20261231104000_magi25_pricing.sql', 'utf8')
    .split('VALUES')[1].split('ON CONFLICT')[0].trim()
  const [priceId, , model, , , outputRate, inputRate, freeImages] = JSON.parse(`[${magi25Values.slice(1, -1).replaceAll("'", '"')}]`)
  const magi25 = { ...magi2, id: priceId, model_id: model, output_usd_per_second: outputRate,
    input_usd_per_second: inputRate, free_image_references: freeImages, updated_at: '2026-12-31T10:40:00Z' }
  const happyWanSql = readFileSync('supabase/migrations/20261207184030_happywan_standard_pricing.sql', 'utf8')
  const happyWan = [...happyWanSql.matchAll(/\('(\d+p)', ([\d.]+)\)/g)].flatMap(([, resolution, rate]) =>
    [...happyWanSql.matchAll(/\('(generate|edit|extend)'\)/g)].map(([, operation]): MediaPrice => ({
      id: `video:happywan:${resolution}:${operation}`, kind: 'video', model_id: 'happywan', resolution, operation,
      output_usd_per_second: Number(rate), input_usd_per_second: Number(rate), input_usd_per_image: 0,
      free_image_references: 50, markup: 2, unfiltered_multiplier: 1, is_active: true, updated_at: '2026-12-07T18:40:30Z',
    })))
  const seedSql = readFileSync('supabase/migrations/20261218200000_seedance26_evolink.sql', 'utf8')
  const seed26 = [...seedSql.matchAll(/\('(seedance-2.6(?:-flash)?)','(720p|1080p|4k)',([\d.]+),([\d.]+),(\d+)\)/g)]
    .flatMap(([, model, resolution, base, ref, n]) => ['generate', 'edit', 'extend'].map(operation => ({
      id: 'video:' + model + ':' + resolution + ':' + operation, kind: 'video', model_id: model,
      resolution, operation, output_usd_per_second: Number(base), video_reference_usd_per_second: Number(ref),
      input_usd_per_second: 0, input_usd_per_image: 0, free_image_references: Number(n), markup: 2,
      unfiltered_multiplier: 1, is_active: true, updated_at: '2026-12-18T20:00:00Z',
    } as MediaPrice)))
  const standardSql = readFileSync('supabase/migrations/20261221090000_seedance26_standard_rates.sql', 'utf8')
  for (const [, res, oldBase, oldRef, base, ref] of standardSql.matchAll(/\('(720p|1080p|4k)', ([\d.]+), ([\d.]+), ([\d.]+), ([\d.]+)\)/g)) {
    for (const row of seed26.filter(p => p.model_id === 'seedance-2.6' && p.resolution === res &&
      p.output_usd_per_second === Number(oldBase) && p.video_reference_usd_per_second === Number(oldRef))) {
      row.output_usd_per_second = Number(base)
      row.video_reference_usd_per_second = Number(ref)
      row.unfiltered_multiplier = Number(standardSql.match(/SET[^;]+?unfiltered_multiplier = ([\d.]+)/)?.[1])
    }
  }
  const redberrySql = readFileSync('supabase/migrations/20261221080000_redberry_pricing.sql', 'utf8')
  const redberry = [...redberrySql.matchAll(/\('(redberry-1\.0(?:-turbo)?)', '([\w-]+)', ([\d.]+), ([\d.]+)\)/g)]
    .map(([, model_id, resolution, output, input]): MediaPrice => ({
      id: `video:${model_id}:${resolution}:generate`, kind: 'video', model_id, resolution, operation: 'generate',
      output_usd_per_second: Number(output), input_usd_per_second: Number(input), input_usd_per_image: 0,
      free_image_references: 7, markup: 2, unfiltered_multiplier: 1, is_active: true, updated_at: '2026-12-21T08:00:00Z',
    }))
  return [...redberry, ...seed26, ...existing, ...additions, ...kling4, magi2, magi25, ...happyWan, ...upscale, ...suno, ...flash, ...native4k, { ...upscale[0], id: 'video:bytedance-video-upscale:720p:generate', resolution: '720p', output_usd_per_second: .0072 }, { ...existing.find(p => p.id === 'video:seedance-2.5:480p:generate')!, id: 'video:seedance-2.5-eco:480p:generate', model_id: 'seedance-2.5-eco' }]
}

export function seededTokenRates(): TokenRate[] {
  const sql = ['20260903113857_media_pricing_catalog.sql', '20261217225000_muse_video_2.sql']
    .map(file => readFileSync('supabase/migrations/' + file, 'utf8')).join('\n').split('INSERT INTO public.token_rates')[1].split('ON CONFLICT')[0]
  const grok47 = readFileSync('supabase/migrations/20261119062431_grok_47_openrouter_agent_rate.sql', 'utf8')
  return [sql, grok47].join('\n').split('\n').filter(line => line.startsWith("('")).map(line => {
    const [model_id, display_name, input_per_1m, output_per_1m, cache_read_per_1m, cache_write_per_1m, markup, is_active] = JSON.parse(`[${line.slice(1, line.lastIndexOf(')')).replaceAll("'", '"')}]`)
    return { model_id, display_name, input_per_1m, output_per_1m, cache_read_per_1m, cache_write_per_1m, markup, is_active }
  })
}
