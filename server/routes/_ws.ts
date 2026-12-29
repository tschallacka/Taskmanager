// The WebSocket endpoint clients listen on for changes to their workspace.
//
// It carries no requests: everything the browser needs it still fetches over
// HTTP. This socket only says "something in your workspace changed", so a client
// knows when to refetch instead of polling for it.
//
// A public page connects here too. It has no session, so it asks for the one
// board it was given a link to, and gets it only while that link is live.
import { auth } from '../lib/auth'
import { customerTopic, guestTopic, subscribePeer, unsubscribePeer, userTopic, workspaceTopic, publicProjectTopic } from '../utils/realtime'
import { customerIdsOf } from '../utils/auth-helpers'
import { guestProjectIdsOf } from '../utils/guests'
import { findPublicProject } from '../utils/publicAccess'
import { memberTeamsOf } from '../utils/boardTree'

const UNAUTHORIZED = 4401
const NOT_SHARED = 4404

function headersOf(peer: { request?: { headers?: unknown } }): Headers {
  const raw = peer.request?.headers
  if (raw instanceof Headers) return raw
  return new Headers((raw ?? {}) as Record<string, string>)
}

/**
 * Everything a person can open, as topics: their own boards, every team they are in, the customers they log in for, the
 * boards they are a guest on, and their own channel for what is addressed to them and no one else. The list on screen
 * holds all of it (GET /api/projects), so the news does too, whichever workspace is open.
 */
async function topicsOf(userId: string): Promise<string[]> {
  const [teams, customers, guestBoards] = await Promise.all([memberTeamsOf(userId), customerIdsOf(userId), guestProjectIdsOf(userId)])
  return [
    userTopic(userId),
    workspaceTopic(userId, null),
    ...[...teams].map(teamId => workspaceTopic(userId, teamId)),
    ...customers.map(customerTopic),
    ...guestBoards.map(guestTopic)
  ]
}

/**
 * The topic behind a `?public=project:<id>` request, or null when nothing is
 * shared under that id. The share is checked here exactly as the HTTP
 * endpoints check it: a socket must not become a way to watch a board whose
 * link was never handed out.
 */
async function publicTopic(request: string): Promise<string | null> {
  const separator = request.indexOf(':')
  if (separator < 0) return null
  const kind = request.slice(0, separator)
  const id = request.slice(separator + 1)
  if (!id) return null
  if (kind === 'project') return await findPublicProject(id) ? publicProjectTopic(id) : null
  return null
}

export default defineWebSocketHandler({
  async open(peer) {
    const query = new URL(peer.request?.url ?? 'http://localhost/_ws').searchParams
    // The tab identifies itself so its own writes are not echoed back to it.
    const clientId = query.get('client')

    const shared = query.get('public')
    if (shared) {
      const topic = await publicTopic(shared)
      if (!topic) {
        peer.close(NOT_SHARED, 'Not shared')
        return
      }
      subscribePeer(peer, topic, clientId)
      peer.send(JSON.stringify({ type: 'ready' }))
      return
    }

    const headers = headersOf(peer)
    const session = await auth.api.getSession({ headers }).catch(() => null)
    if (!session) {
      peer.close(UNAUTHORIZED, 'Unauthorized')
      return
    }

    subscribePeer(peer, await topicsOf(session.user.id), clientId, session.user.id)
    peer.send(JSON.stringify({ type: 'ready' }))
  },

  message(peer, message) {
    // Keep-alive only; the socket takes no commands.
    if (message.text() === 'ping') peer.send(JSON.stringify({ type: 'pong' }))
  },

  close(peer) {
    unsubscribePeer(peer)
  },

  error(peer) {
    unsubscribePeer(peer)
  }
})
