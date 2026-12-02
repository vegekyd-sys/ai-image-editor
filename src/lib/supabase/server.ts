import { createServerClient } from '@supabase/ssr'
import { fetchWithWorkspaceReceipt } from './workspace-fetch'
import { cookies } from 'next/headers'

export async function createClient(signal?: AbortSignal) {
  const cookieStore = await cookies()
  const requestFetch: typeof fetch = signal
    ? (input, init) => fetchWithWorkspaceReceipt(input, {
        ...init,
        signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
      })
    : fetchWithWorkspaceReceipt

  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      global: { fetch: requestFetch },
      cookies: {
        getAll() {
          return cookieStore.getAll()
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            )
          } catch {
            // The `setAll` method was called from a Server Component.
            // This can be ignored if you have middleware refreshing sessions.
          }
        },
      },
    }
  )
}
