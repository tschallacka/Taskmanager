// What this device keeps of the last visit, so the app opens on it at once and corrects it from the server after that: the
// projects, the boards opened last, the descriptions read last and a still picture of each board. The page's own script reads
// it before the app has arrived (app/spa-loading-template.html), so the names here and there are the same.
//
// It belongs to one person until their session ends. It is only used while the owner's note in localStorage says so, and the
// note goes first when it is erased: another tab that still has the app open then keeps nothing more.

const DB_NAME = 'taskmanager-kept'
const STORE = 'kept'
/** Whose it is and until when it may be used, as JSON in localStorage. */
export const OWNER_KEY = 'tm-kept-for'
/** The pictures are in localStorage, which can be read at once: the page draws one before anything else runs. */
export const PICTURE_PREFIX = 'tm-picture:'
const MOST_PICTURES = 4

interface Entry {
  key: string
  at: number
  // Text, so what is kept is a copy and never a live object of the store.
  json: string
}

function owner(): { user: string, until: number } | null {
  try {
    const note = JSON.parse(localStorage.getItem(OWNER_KEY) ?? 'null') as { user: string, until: number } | null
    return note && note.until > Date.now() ? note : null
  } catch {
    return null
  }
}

let opening: Promise<IDBDatabase | null> | null = null
function database(): Promise<IDBDatabase | null> {
  opening ??= new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, 1)
      request.onupgradeneeded = () => {
        request.result.createObjectStore(STORE, { keyPath: 'key' }).createIndex('at', 'at')
      }
      request.onsuccess = () => {
        // Another tab may need it gone.
        request.result.onversionchange = () => request.result.close()
        resolve(request.result)
      }
      request.onerror = () => resolve(null)
      request.onblocked = () => resolve(null)
    } catch {
      // A browser that refuses storage keeps nothing, and the app opens as it does for a new visitor.
      resolve(null)
    }
  })
  return opening
}

/** Runs one transaction. A failure of the storage is never the app's: it resolves with nothing. */
async function run<R>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<R> | undefined): Promise<R | undefined> {
  const db = await database()
  if (!db) return undefined
  return new Promise((resolve) => {
    try {
      const transaction = db.transaction(STORE, mode)
      const request = work(transaction.objectStore(STORE))
      transaction.oncomplete = () => resolve(request?.result)
      transaction.onerror = () => resolve(undefined)
      transaction.onabort = () => resolve(undefined)
    } catch {
      resolve(undefined)
    }
  })
}

// Answers that came before the session's own, on a first visit: they are kept once it is known whose they are. After that
// moment nothing is held any more: without an owner it is dropped, or it could end up with the next person.
const held = new Map<string, unknown>()
let ownerKnown = false

export async function keep(key: string, value: unknown): Promise<void> {
  if (!owner()) {
    if (!ownerKnown) held.set(key, value)
    return
  }
  const json = JSON.stringify(value)
  // Asked again at the moment of writing: the session may have ended while the database opened.
  await run('readwrite', store => owner() ? store.put({ key, at: Date.now(), json } satisfies Entry) : undefined)
}

export async function readKept<T>(key: string): Promise<T | undefined> {
  if (!owner()) return undefined
  const entry = await run<Entry | undefined>('readonly', store => store.get(key) as IDBRequest<Entry | undefined>)
  try {
    return entry ? JSON.parse(entry.json) as T : undefined
  } catch {
    return undefined
  }
}

export async function dropKept(key: string): Promise<void> {
  await run('readwrite', store => store.delete(key))
}

function pictureKeys(): string[] {
  return Object.keys(localStorage).filter(key => key.startsWith(PICTURE_PREFIX))
}

/** Keeps the picture of a page; the oldest ones make room. */
export function keepPicture(path: string, picture: Record<string, unknown>) {
  if (!owner()) return
  try {
    const age = (key: string) => Number(/"at":(\d+)/.exec(localStorage.getItem(key)?.slice(0, 40) ?? '')?.[1] ?? 0)
    const others = pictureKeys().filter(key => key !== PICTURE_PREFIX + path).sort((a, b) => age(b) - age(a))
    for (const key of others.slice(MOST_PICTURES - 1)) localStorage.removeItem(key)
    localStorage.setItem(PICTURE_PREFIX + path, JSON.stringify({ at: Date.now(), ...picture }))
  } catch {
    // No room or no storage: the next visit starts without a picture.
  }
}

export function dropPicture(path: string) {
  try {
    localStorage.removeItem(PICTURE_PREFIX + path)
  } catch {
    // There was none.
  }
}

/** The session as the server just gave it. What was kept for somebody else goes. */
export async function keepFor(user: string, until: number): Promise<void> {
  const before = owner()
  const waiting = ownerKnown ? [] : [...held]
  // The new owner's note is set in the same moment: an answer that arrives while the storage is being emptied is theirs, and is
  // written after that.
  const erased = before?.user === user ? undefined : eraseKept()
  try {
    localStorage.setItem(OWNER_KEY, JSON.stringify({ user, until }))
  } catch {
    // Storage refused: nothing is kept.
    return
  }
  ownerKnown = true
  held.clear()
  await erased
  for (const [key, value] of waiting) void keep(key, value)
}

/** Signing out, a session that ended, another person: nothing of the last one stays on the device. */
export async function eraseKept(): Promise<void> {
  try {
    localStorage.removeItem(OWNER_KEY)
    for (const key of pictureKeys()) localStorage.removeItem(key)
  } catch {
    // Without the note nothing was kept either.
  }
  ownerKnown = true
  held.clear()
  await run('readwrite', store => store.clear())
}

/** Of each kind the newest few stay. */
export async function pruneKept(limits: [prefix: string, most: number][], maxAgeMs: number): Promise<void> {
  const now = Date.now()
  const seen = new Map<string, number>()
  await run('readwrite', (store) => {
    const cursor = store.index('at').openCursor(null, 'prev')
    cursor.onsuccess = () => {
      const at = cursor.result
      if (!at) return
      const entry = at.value as Entry
      const kind = limits.find(([prefix]) => entry.key.startsWith(prefix))
      const count = kind ? (seen.get(kind[0]) ?? 0) + 1 : 0
      if (kind) seen.set(kind[0], count)
      if (now - entry.at > maxAgeMs || (kind && count > kind[1])) at.delete()
      at.continue()
    }
    return undefined
  })
}
