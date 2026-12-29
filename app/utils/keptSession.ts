import { fetchWithEarly, keptJson } from './earlyFetch'
import { eraseKept, keep, keepFor } from './kept'

// The session of the last visit, so the app starts on it while the server is asked whether it still holds. The server decides:
// it answers every request for itself, and when it says there is no session what was kept goes and the login page opens.

export const SESSION_PATH = '/api/auth/get-session'

interface SessionBody {
  session: { token?: string, expiresAt: string | number, activeOrganizationId?: string | null }
  user: { id: string }
}

/** The token is the session itself. It lives in a cookie no script can read, and is never written to the device by one. */
function withoutToken(body: SessionBody) {
  const { token: _token, ...session } = body.session
  return { ...body, session }
}

/** Keeps a session the server just gave, or erases everything when it says there is none. */
export async function noteSession(body: SessionBody | null) {
  if (!body?.user) return eraseKept()
  await keepFor(body.user.id, new Date(body.session.expiresAt).getTime())
  await keep(SESSION_PATH, withoutToken(body))
}

interface SessionEvents {
  /** The server's session took the place of the kept one. */
  fresh: (body: SessionBody) => void
  /** The kept session is over. */
  over: () => void
}

export function sessionFetch(events: SessionEvents) {
  let first = true
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const isRead = (init?.method ?? 'GET').toUpperCase() === 'GET'
      && new URL(input instanceof Request ? input.url : String(input), globalThis.location?.origin ?? 'http://localhost').pathname === SESSION_PATH
    if (!isRead) return fetchWithEarly(input, init)

    const request = fetchWithEarly(input, init)
    // Handled below, after the device has been read: until then a failure is not an unhandled one.
    request.catch(() => {})
    // Only the read that starts the app may use the kept one. Any later read is asked because something changed.
    const kept = first ? await keptJson<SessionBody>(SESSION_PATH) : undefined
    first = false
    if (!kept) {
      const response = await request
      if (response.ok) void response.clone().json().then(noteSession).catch(() => {})
      return response
    }
    request.then(async (response) => {
      if (!response.ok) return
      const body = await response.json() as SessionBody | null
      await noteSession(body)
      if (body?.user) events.fresh(body)
      else events.over()
    }).catch(() => {
      // No connection: the app goes on with what it has, and each request it makes says so for itself.
    })
    return new Response(JSON.stringify(kept), { headers: { 'content-type': 'application/json' } })
  }
}
