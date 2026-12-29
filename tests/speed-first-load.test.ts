// Speed, first load: the page asks for its data before the app's code has arrived, the start waits for nothing it does not
// need, and the first screen loads only its own code.
import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { EARLY_MAX_AGE_MS, SIGNED_IN_KEY, earlyJson, fetchWithEarly, takeEarly } from '../app/utils/earlyFetch'

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const host = globalThis as { __tmEarly?: { at: number, answers: Record<string, Promise<Response>> } }
const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }))
const realFetch = globalThis.fetch

beforeEach(() => {
  delete host.__tmEarly
})
afterEach(() => {
  globalThis.fetch = realFetch
})

test('an early answer is used once, and the next call asks', async () => {
  host.__tmEarly = { at: Date.now(), answers: { '/api/projects': json(['early']) } }
  let asked = 0
  const ask = async () => {
    asked += 1
    return ['asked']
  }
  assert.deepEqual(await earlyJson('/api/projects', ask), ['early'])
  assert.equal(asked, 0)
  assert.deepEqual(await earlyJson('/api/projects', ask), ['asked'])
})

test('a refused, broken or old early answer is not used', async () => {
  const ask = async () => 'asked'
  host.__tmEarly = { at: Date.now(), answers: { '/a': json({}, 401), '/b': Promise.reject(new Error('offline')) } }
  assert.equal(await earlyJson('/a', ask), 'asked')
  assert.equal(await earlyJson('/b', ask), 'asked')
  host.__tmEarly = { at: 1000, answers: { '/c': json('early') } }
  assert.equal(takeEarly('/c', 1000 + EARLY_MAX_AGE_MS + 1), null)
})

test('when the request itself fails too, its own error reaches the caller, and it is asked once', async () => {
  host.__tmEarly = { at: Date.now(), answers: { '/a': json({}, 500) } }
  let asked = 0
  await assert.rejects(earlyJson('/a', async () => {
    asked += 1
    throw new Error('404')
  }), /404/)
  assert.equal(asked, 1)
})

test('the auth client takes an early answer for a GET only', async () => {
  globalThis.fetch = (async () => new Response('"server"')) as typeof fetch
  host.__tmEarly = { at: Date.now(), answers: { '/api/auth/get-session': json('early') } }
  assert.equal(await (await fetchWithEarly('http://localhost/api/auth/get-session', { method: 'POST' })).json(), 'server')
  assert.equal(await (await fetchWithEarly('http://localhost/api/auth/get-session')).json(), 'early')
})

// Runs the template's early script as the browser would, and gives back what it asked for.
function askedOn(pathname: string, signedIn = true, answer: (path: string) => Promise<unknown> = () => Promise.resolve()): string[] {
  const script = [...read('app/spa-loading-template.html').matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]!).find(s => s.includes('__tmEarly'))!
  const asked: string[] = []
  const window: Record<string, unknown> = { fetch: true }
  vm.runInNewContext(script, {
    window,
    location: { pathname },
    localStorage: { getItem: (key: string) => key === SIGNED_IN_KEY && signedIn ? '1' : null },
    fetch: (path: string) => {
      asked.push(path)
      return answer(path)
    }
  })
  return asked
}

test('the page asks early for a board and its people on a direct link, also on a link to a task', () => {
  const start = ['/api/auth/get-session', '/api/projects', '/api/settings']
  const board = ['/api/projects/mw7vn0cp9pspxfvjru/board?small=1', '/api/projects/mw7vn0cp9pspxfvjru/people']
  assert.match(read('app/composables/useProjects.ts'), /const boardAddress = \(id: string\) => `\/api\/projects\/\$\{id\}\/board\?small=1`/, 'the app asks for the same address, or the early answer is not used')
  assert.deepEqual(askedOn('/projects/mw7vn0cp9pspxfvjru'), [...start, ...board])
  assert.deepEqual(askedOn('/projects/mw7vn0cp9pspxfvjru/mwqkdlwb925fiobclt4'), [...start, ...board, '/api/tasks/mwqkdlwb925fiobclt4'], 'and the task\'s text')
  assert.deepEqual(askedOn('/projects/portfolios'), start, 'a page beside the boards is not taken for one')
})

test('a device that does not know the person asks for the session first, and for the rest only when it names somebody', async () => {
  const session = (user: unknown) => (path: string) => path === '/api/auth/get-session' ? json({ user }) : json([])
  const board = '/projects/mw7vn0cp9pspxfvjru'
  assert.deepEqual(askedOn(board, false), ['/api/auth/get-session'])
  const nobody = askedOn(board, false, session(null))
  const somebody = askedOn(board, false, session({ id: 'u1' }))
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.deepEqual(nobody, ['/api/auth/get-session'])
  assert.deepEqual(somebody, askedOn(board))
  assert.match(read('app/pages/login.vue'), /async function finish\(\) \{[^}]*rememberSignedIn\(true\)/, 'a sign-in tells the device')
})

test('nothing is asked on a page a visitor can open', () => {
  assert.deepEqual(askedOn('/login'), [])
  assert.deepEqual(askedOn('/invite/abc'), [])
  assert.deepEqual(askedOn('/public/project/mw7vn0cp9pspxfvjru'), [])
})

test('no start plugin holds the app back', () => {
  for (const name of ['init-projects', 'init-settings', 'realtime']) {
    assert.match(read(`app/plugins/${name}.client.ts`), /export default defineNuxtPlugin\(\(\) => \{/, `${name} is not async`)
  }
})

test('the board page loads the other views and the task panel apart from the board', () => {
  const page = read('app/pages/projects/[id].vue')
  for (const view of ['Overview', 'List', 'Timeline', 'Calendar', 'Dashboard', 'Messages', 'Time', 'Settings', 'Files']) {
    assert.match(page, new RegExp(`<LazyKanbanProject${view}View`))
  }
  assert.match(page, /<LazyKanbanTaskDrawer\s+v-if="panelWanted"/)
  assert.match(read('app/layouts/app.vue'), /<template v-if="pageDrawn">\s*<LazySearchModal \/>\s*<LazyAiChatWidget \/>/)
  assert.match(read('app/components/kanban/TaskDrawer.vue'), /import\('~\/components\/RichEditor\.vue'\)/)
})

test('the service worker fetches only the page ahead, and keeps the built files it has used', () => {
  const config = read('nuxt.config.ts')
  assert.match(config, /globPatterns: \['\*\.\{html,svg,ico\}', '_nuxt\/entry\*\.css'\]/)
  assert.match(config, /cacheName: 'taskmanager-assets'/)
})
