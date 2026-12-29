// What this device keeps of a visit: it belongs to one person, ends with their session, never holds the session's token, and is
// only drawn until the server answers (app/utils/kept.ts, keptSession.ts, earlyFetch.ts, pagePicture.ts). No browser: the
// storage is a small stand-in that behaves as the two calls the code makes need.
// Run: TSX_TSCONFIG_PATH=.nuxt/tsconfig.app.json node --import tsx --test tests/kept-device.test.ts
import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

const local = new Map<string, string>()
const rows = new Map<string, { key: string, at: number, json: string }>()
const host = globalThis as unknown as Record<string, unknown>
// localStorage lists its keys as its own properties.
host.localStorage = new Proxy({
  getItem: (key: string) => local.get(key) ?? null,
  setItem: (key: string, value: string) => void local.set(key, value),
  removeItem: (key: string) => void local.delete(key)
}, { ownKeys: () => [...local.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) })

const request = <T>(result: T) => {
  const answer: { result: T, onsuccess?: () => void } = { result }
  queueMicrotask(() => answer.onsuccess?.())
  return answer
}
const objectStore = {
  put: (entry: { key: string, at: number, json: string }) => request(void rows.set(entry.key, entry)),
  get: (key: string) => request(rows.get(key)),
  delete: (key: string) => request(void rows.delete(key)),
  clear: () => request(rows.clear())
}
host.indexedDB = {
  open: () => request({
    transaction: () => {
      const transaction: { oncomplete?: () => void, objectStore: () => typeof objectStore } = { objectStore: () => objectStore }
      setTimeout(() => transaction.oncomplete?.(), 0)
      return transaction
    }
  })
}

const { OWNER_KEY, PICTURE_PREFIX, eraseKept, keep, keepFor, keepPicture, readKept } = await import('../app/utils/kept')
const { SESSION_PATH, noteSession, sessionFetch } = await import('../app/utils/keptSession')
const { keptThenFresh } = await import('../app/utils/earlyFetch')
const { pictureOf } = await import('../app/utils/pagePicture')

const hour = 60 * 60 * 1000
const session = (user: string, until = Date.now() + hour) => ({ session: { token: 'the-secret-token', expiresAt: new Date(until).toISOString() }, user: { id: user, name: user } })
const settle = () => new Promise(resolve => setTimeout(resolve, 5))

// The start of a page can be seen once only, so it runs here, before the tests set an owner.
await keep('/api/projects', ['first'])
const beforeOwner = rows.size
const owning = keepFor('ann', Date.now() + hour)
await keep('/api/projects/b', ['while the storage is emptied'])
await owning
await settle()
const afterOwner = await readKept('/api/projects')
const meanwhile = await readKept('/api/projects/b')

test('an answer that came before the session is kept once it is known whose it is, and only then', () => {
  assert.equal(beforeOwner, 0)
  assert.deepEqual(afterOwner, ['first'])
  assert.deepEqual(meanwhile, ['while the storage is emptied'])
})

beforeEach(async () => {
  host.fetch = () => Promise.reject(new Error('no network'))
  await eraseKept()
  await keepFor('ann', Date.now() + hour)
})

test('signing out leaves nothing, and a tab that is still open keeps nothing after it', async () => {
  await keep('/api/projects', ['mine'])
  keepPicture('/projects/a', { html: 'x' })
  await eraseKept()
  assert.equal(rows.size, 0)
  assert.equal(local.size, 0)
  await keep('/api/projects', ['mine'])
  keepPicture('/projects/a', { html: 'x' })
  assert.equal(rows.size, 0)
  assert.equal(local.size, 0)
})

test('the next person gets nothing of the last one, not even what was still on its way', async () => {
  await keep('/api/projects', ['of ann'])
  await eraseKept()
  await keep('/api/projects', ['of ann, late'])
  await keepFor('ben', Date.now() + hour)
  await settle()
  assert.equal(await readKept('/api/projects'), undefined)
  await keep('/api/projects', ['of ben'])
  await keepFor('ann', Date.now() + hour)
  assert.equal(rows.size, 0, 'and the other way, without signing out in between')
})

test('what is kept is not read after the session has ended', async () => {
  await keep('/api/projects', ['mine'])
  local.set(OWNER_KEY, JSON.stringify({ user: 'ann', until: Date.now() - 1 }))
  assert.equal(await readKept('/api/projects'), undefined)
})

test('the session is kept without its token, and no session erases everything', async () => {
  await noteSession(session('ann'))
  assert.equal((rows.get(SESSION_PATH)?.json ?? '').includes('the-secret-token'), false)
  assert.match(rows.get(SESSION_PATH)!.json, /"id":"ann"/)
  await noteSession(null)
  assert.equal(rows.size, 0)
  assert.equal(local.has(OWNER_KEY), false)
})

const json = (body: unknown) => new Response(JSON.stringify(body))

test('the app starts on the kept session once; the server\'s answer follows, and an ended one is told', async () => {
  await noteSession(session('ann'))
  const told: string[] = []
  const events = { fresh: (body: { user: { id: string } }) => void told.push(body.user.id), over: () => void told.push('over') }
  let ask = sessionFetch(events)
  let answer: (body: unknown) => void = () => {}
  host.fetch = () => new Promise<Response>((resolve) => {
    answer = body => resolve(json(body))
  })
  const first = await (await ask(SESSION_PATH)).json() as { user: { id: string } }
  assert.equal(first.user.id, 'ann', 'without waiting for the server')
  assert.deepEqual(told, [])
  answer(session('ann'))
  await settle()
  assert.deepEqual(told, ['ann'])

  // A later read is asked because something changed: it waits for the server.
  host.fetch = () => Promise.resolve(json(session('ann')))
  assert.equal(((await (await ask(SESSION_PATH)).json()) as { session: { token: string } }).session.token, 'the-secret-token')

  await settle()
  ask = sessionFetch(events)
  host.fetch = () => Promise.resolve(json(null))
  await ask(SESSION_PATH)
  await settle()
  assert.equal(told.at(-1), 'over')
  assert.equal(rows.size, 0)
})

test('without a connection the kept session stays', async () => {
  await noteSession(session('ann'))
  const told: string[] = []
  await sessionFetch({ fresh: () => void told.push('fresh'), over: () => void told.push('over') })(SESSION_PATH)
  await settle()
  assert.deepEqual(told, [])
  assert.ok(rows.has(SESSION_PATH))
})

test('a kept answer is used until the server\'s comes; without one the server is waited for', async () => {
  await keep('/api/projects', ['old'])
  const got: string[][] = []
  let answer: (value: string[]) => void = () => {}
  const asked = new Promise<string[]>((resolve) => {
    answer = resolve
  })
  const first = await keptThenFresh('/api/projects', () => asked, value => void got.push(value))
  assert.deepEqual(first, ['old'])
  answer(['new'])
  await settle()
  assert.deepEqual(got, [['new']])
  assert.deepEqual(await keptThenFresh('/api/other', () => Promise.resolve(['only']), value => void got.push(value)), ['only'])
  await assert.rejects(keptThenFresh('/api/other', () => Promise.reject(new Error('refused')), () => {}))
  assert.deepEqual(await keptThenFresh('/api/projects', () => Promise.reject(new Error('refused')), () => {}), ['old'])
})

test('only the last few pictures stay', async () => {
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) {
    keepPicture(`/projects/${id}`, { html: id })
    await settle()
  }
  assert.deepEqual([...local.keys()].filter(key => key.startsWith(PICTURE_PREFIX)).map(key => key.at(-1)), ['c', 'd', 'e', 'f'])
})

// A node as the picture reads one.
interface Drawn { nodeType: number, tagName?: string, textContent?: string, attributes?: { name: string, value: string }[], childNodes?: Drawn[], getAttribute?: (name: string) => string | null }
const text = (value: string): Drawn => ({ nodeType: 3, textContent: value })
const element = (tagName: string, attributes: Record<string, string>, ...childNodes: Drawn[]): Drawn => ({
  nodeType: 1, tagName: tagName.toUpperCase(), childNodes,
  attributes: Object.entries(attributes).map(([name, value]) => ({ name, value })),
  getAttribute: name => attributes[name] ?? null
})

test('a picture holds no script, link, handler or foreign image, and text stays text', () => {
  const picture = pictureOf(element('div', {},
    element('a', { 'href': 'javascript:alert(1)', 'class': 'card', 'data-card-id': 't1', 'onclick': 'x()', 'id': 'top' }, text('<img src=x onerror=alert(1)> & "more"')),
    element('script', {}, text('alert(1)')),
    element('style', {}, text('body{}')),
    element('iframe', { src: '/x' }),
    element('img', { src: 'https://elsewhere.example/a.png' }),
    element('img', { src: '//elsewhere.example/a.png' }),
    element('img', { src: '/api/attachments/tasks/t1/a.png', onerror: 'x()' }),
    element('span', { class: '"><script>alert(1)</script>' })
  ) as unknown as Element)
  assert.equal(picture, '<span class="card" data-card-id="t1">&lt;img src=x onerror=alert(1)&gt; &amp; &quot;more&quot;</span>'
  + '<img><img><img src="/api/attachments/tasks/t1/a.png" alt=""><span class="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"></span>')
})

test('the page and the app use the same names for what is kept', () => {
  const page = read('app/spa-loading-template.html')
  const kept = read('app/utils/kept.ts')
  assert.match(page, /indexedDB\.open\('taskmanager-kept', 1\)/)
  assert.match(kept, /const DB_NAME = 'taskmanager-kept'\nconst STORE = 'kept'/)
  assert.match(page, /createObjectStore\('kept', \{ keyPath: 'key' \}\)\.createIndex\('at', 'at'\)/)
  assert.ok(page.includes(`localStorage.getItem('${OWNER_KEY}')`))
  assert.ok(page.includes(`localStorage.getItem('${PICTURE_PREFIX}/projects/'`))
})

test('every way out erases first, and the device serves the pages of the signed-in app alone', () => {
  assert.match(read('app/composables/useAuth.ts'), /rememberSignedIn\(false\)\s+await eraseKept\(\)\s+await authClient\.signOut\(\)/)
  assert.match(read('app/pages/invite/[token].vue'), /await eraseKept\(\)\s+await authClient\.signOut\(\)/)
  const config = read('nuxt.config.ts')
  assert.match(config, /additionalManifestEntries: \[\{ url: '\/', revision:/)
  const allowed = new RegExp(/navigateFallbackAllowlist: \[\/(.+)\/\],/.exec(config)![1]!)
  for (const path of ['/', '/projects', '/projects/abc/def?view=list', '/team', '/settings/account']) assert.equal(allowed.test(path), true, path)
  for (const path of ['/api/auth/callback/github', '/login', '/invite/abc', '/public/project/x', '/crew/SKILL.md', '/privacy', '/_ws', '/admin', '/teamwork']) assert.equal(allowed.test(path), false, path)
})
