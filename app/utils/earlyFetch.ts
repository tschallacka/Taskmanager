// The requests the page itself starts before the app's JavaScript has arrived (app/spa-loading-template.html), so a cold load
// does not wait for the bundle before it asks for its data. The app takes each answer once. An answer that is missing, old
// or not a success is not used: the caller's own request runs instead, with its own error handling.
//
// Beside each request it reads what this device kept of the same address (kept.ts), so the app can draw that while the
// answer is on its way.
import { readKept } from './kept'

export interface EarlyAnswers {
  at: number
  answers: Record<string, Promise<Response>>
  kept?: Record<string, Promise<unknown>>
}

/** Set while somebody is signed in, so the page of a signed-out visitor asks for nothing. Only a hint: the server decides. */
export const SIGNED_IN_KEY = 'tm-signed-in'

/** An answer older than this is asked for again: the data may have changed since. */
export const EARLY_MAX_AGE_MS = 30_000

function store(): EarlyAnswers | undefined {
  return (globalThis as { __tmEarly?: EarlyAnswers }).__tmEarly
}

/** Takes the early answer for a path, or null. A second call for the same path gets null. */
export function takeEarly(path: string, now = Date.now()): Promise<Response> | null {
  const early = store()
  const answer = early?.answers[path]
  if (!early || !answer) return null
  early.answers = Object.fromEntries(Object.entries(early.answers).filter(([key]) => key !== path))
  return now - early.at > EARLY_MAX_AGE_MS ? null : answer
}

/** The early answer's JSON, or what `ask` gives when there is no usable one. */
export async function earlyJson<T>(path: string, ask: () => Promise<T>): Promise<T> {
  const answer = takeEarly(path)
  if (answer) {
    try {
      const response = await answer
      if (response.ok) return await response.json() as T
    } catch {
      // The early request broke off: ask again below.
    }
  }
  return ask()
}

/** What the device kept for a path: read ahead by the page, else read now. Undefined when there is nothing. */
export async function keptJson<T>(path: string): Promise<T | undefined> {
  const early = store()?.kept
  const ahead = early?.[path]
  if (!early || !ahead) return readKept<T>(path)
  Reflect.deleteProperty(early, path)
  return await ahead.catch(() => undefined) as T | undefined
}

/**
 * What the device kept, or the server's answer when nothing was kept or it was there first. `fresh` gets every answer of the
 * server, also one that follows a kept value. When the request behind a kept value fails, the kept value stays.
 */
export async function keptThenFresh<T>(path: string, ask: () => Promise<T>, fresh: (value: T) => void): Promise<T> {
  let answered = false
  const request = earlyJson(path, ask).then((value) => {
    answered = true
    fresh(value)
    return value
  })
  const reading = keptJson<T>(path)
  // An answer ends the wait for the kept value; a failure does not. The caller hears of a failure when there is none.
  const kept = await Promise.race([reading, request.then(() => undefined, () => reading)])
  return answered || kept === undefined ? request : kept
}

/** A fetch that uses the early answer for a plain GET, for a client that brings its own request code (better-auth). */
export async function fetchWithEarly(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if ((init?.method ?? 'GET').toUpperCase() === 'GET' && (typeof input === 'string' || input instanceof URL)) {
    const url = new URL(String(input), globalThis.location?.origin ?? 'http://localhost')
    const answer = takeEarly(url.pathname + url.search)
    if (answer) {
      try {
        const response = await answer
        if (response.ok) return response
      } catch {
        // As above.
      }
    }
  }
  return fetch(input, init)
}

/** Remembers whether somebody is signed in, for the next cold load. */
export function rememberSignedIn(signedIn: boolean) {
  try {
    if (signedIn) localStorage.setItem(SIGNED_IN_KEY, '1')
    else localStorage.removeItem(SIGNED_IN_KEY)
  } catch {
    // Storage refused: the next load asks for its data a little later.
  }
}
