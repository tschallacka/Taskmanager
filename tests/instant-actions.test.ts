// A change shows before the server has answered, goes back when it is refused, and is never undone on screen by a board read
// that left before it was saved (app/utils/boardWrites.ts, app/composables/useProjects.ts). No browser, no database.
// Run: TSX_TSCONFIG_PATH=.nuxt/tsconfig.app.json node --import tsx --test tests/instant-actions.test.ts
import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import * as vue from 'vue'
import type { ProjectTask } from '../app/composables/useProjects'
import { createWriteQueue, newRowId, slotBetween } from '../app/utils/boardWrites'
import { taskText } from '../app/utils/taskTexts'

interface Call { url: string, query: Record<string, string>, method: string, body: Record<string, unknown>, answer: (value: unknown) => void, refuse: () => void }
let calls: Call[] = []

const autoImports = globalThis as unknown as Record<string, unknown>
for (const name of ['ref', 'computed', 'watch', 'reactive', 'shallowRef', 'readonly', 'toValue', 'watchEffect', 'onScopeDispose', 'getCurrentScope', 'onMounted', 'nextTick', 'unref', 'isRef', 'toRef', 'toRefs'] as const) {
  autoImports[name] ??= (vue as unknown as Record<string, unknown>)[name]
}
autoImports.untypedFetch ??= () => Promise.reject(new Error('no network in tests'))
autoImports.$fetch = (address: string, options: { method?: string, body?: Record<string, unknown>, query?: Record<string, unknown> } = {}) => new Promise((resolve, reject) => {
  const [url, search] = address.split('?') as [string, string | undefined]
  const query = { ...Object.fromEntries(new URLSearchParams(search)), ...Object.fromEntries(Object.entries(options.query ?? {}).map(([key, value]) => [key, String(value)])) }
  calls.push({ url, query, method: options.method ?? 'GET', body: options.body ?? {}, answer: resolve, refuse: () => reject(new Error('refused')) })
})
const { useProjects } = await import('../app/composables/useProjects')
const store = useProjects()

const settle = () => new Promise(resolve => setTimeout(resolve, 0))

async function waitFor(method: string, url: string): Promise<Call> {
  for (let i = 0; i < 50; i++) {
    const at = calls.findIndex(call => call.method === method && call.url === url)
    if (at >= 0) return calls.splice(at, 1)[0]!
    await settle()
  }
  throw new Error(`no ${method} ${url}; open: ${calls.map(call => `${call.method} ${call.url}`).join(', ')}`)
}

function task(id: string, extra: Partial<ProjectTask> = {}): ProjectTask {
  return { id, projectId: 'p', columnId: 'todo', title: id, tags: [], position: 0, createdAt: 1, updatedAt: 1, completedAt: null, deletedAt: null, ...extra }
}
const column = (id: string, position: number) => ({ id, projectId: 'p', name: id, position, createdAt: 1 })
const payload = (tasks: ProjectTask[], subtasks: ProjectTask[] = [], trashedCount = 0) =>
  ({ columns: [column('todo', 0), column('done', 1000)], tasks, subtasks, commentCounts: {}, trashedCount })
const start = () => [task('a', { position: 0 }), task('b', { position: 1000 }), task('c', { columnId: 'done', position: 0 })]
const ids = (columnId: string) => store.columnTasks(columnId).map(row => row.id)
const shown = (id: string) => store.board.value!.tasks.find(row => row.id === id)

beforeEach(async () => {
  for (const call of calls) call.refuse()
  calls = []
  const reload = store.refresh()
  ;(await waitFor('GET', '/api/projects')).answer([])
  // A list that was loaded before is loaded again after the switch.
  await settle()
  if (calls.length) (await waitFor('GET', '/api/tasks')).answer([])
  await reload
  const load = store.loadBoard('p')
  ;(await waitFor('GET', '/api/projects/p/board')).answer(payload(start(), [task('s', { parentTaskId: 'a' })]))
  ;(await waitFor('GET', '/api/projects/p/people')).answer([])
  ;(await waitFor('GET', '/api/projects/p')).answer({ id: 'p', name: 'P', updatedAt: 1 })
  await load
})

test('a tick shows before the server answers', async () => {
  const done = store.updateTask('a', { completed: true })
  assert.ok(shown('a')!.completedAt, 'finished on screen at once')
  ;(await waitFor('PUT', '/api/tasks/a')).answer(task('a', { completedAt: 5, updatedAt: 2 }))
  await done
  assert.equal(shown('a')!.completedAt, 5)
})

test('a change to a task leaves the column list and the other cards the same objects, so only its card draws again', async () => {
  const columns = store.boardColumns.value
  const other = shown('b')
  const done = store.updateTask('a', { completed: true })
  assert.equal(store.boardColumns.value, columns)
  assert.equal(shown('b'), other)
  ;(await waitFor('PUT', '/api/tasks/a')).answer(task('a', { completedAt: 5, updatedAt: 2 }))
  await done
  assert.equal(store.boardColumns.value, columns)
  assert.equal(shown('b'), other)
})

test('a refused change goes back and the caller hears of it', async () => {
  const done = store.updateTask('a', { title: 'New', tags: [' Bug ', 'bug'] })
  assert.equal(shown('a')!.title, 'New')
  assert.deepEqual(shown('a')!.tags, ['bug'])
  ;(await waitFor('PUT', '/api/tasks/a')).refuse()
  await assert.rejects(done)
  assert.equal(shown('a')!.title, 'a')
  // It may have been saved and only the answer lost, so the board is read again.
  await waitFor('GET', '/api/projects/p/board')
})

test('a description is kept apart from the row once saved: until then its editor has it, and a refusal must not put the old text back there', async () => {
  const done = store.updateTask('a', { description: '<p>typed</p>' })
  assert.equal(taskText('a'), undefined)
  ;(await waitFor('PUT', '/api/tasks/a')).answer({ ...task('a', { updatedAt: 2 }), description: '<p>typed</p>' })
  await done
  assert.deepEqual(taskText('a'), { html: '<p>typed</p>', updatedAt: 2 })
  assert.equal('description' in shown('a')!, false)
  assert.deepEqual(shown('a')!.card, { snippet: 'typed' }, 'the card shows its first words')
})

test('a move shows at once, takes its subtasks along, and does not read the whole board again', async () => {
  const done = store.moveTask('a', 'done', 'c', null)
  assert.deepEqual(ids('done'), ['c', 'a'])
  assert.equal(store.subtasks.value[0]!.columnId, 'done')
  ;(await waitFor('PUT', '/api/tasks/a')).answer(task('a', { columnId: 'done', position: 1000, updatedAt: 2 }))
  await done
  await new Promise(resolve => setTimeout(resolve, 450))
  assert.deepEqual(ids('done'), ['c', 'a'])
  assert.equal(calls.length, 0)
})

test('a move the server placed elsewhere reads the board again, since the cards beside it moved too', async () => {
  const done = store.moveTask('a', 'done', 'c', null)
  ;(await waitFor('PUT', '/api/tasks/a')).answer(task('a', { columnId: 'done', position: 7000, updatedAt: 2 }))
  await done
  await new Promise(resolve => setTimeout(resolve, 450))
  await waitFor('GET', '/api/projects/p/board')
})

test('a board read that left before the save does not undo it on screen', async () => {
  const read = store.reloadBoardQuiet('p')
  const early = await waitFor('GET', '/api/projects/p/board')
  const done = store.updateTask('a', { completed: true })
  ;(await waitFor('PUT', '/api/tasks/a')).answer(task('a', { completedAt: 5, updatedAt: 2 }))
  await done
  early.answer(payload(start()))
  await read
  assert.equal(shown('a')!.completedAt, 5)
  await new Promise(resolve => setTimeout(resolve, 450))
  await waitFor('GET', '/api/projects/p/board')
})

test('news from elsewhere lands while a change of ours is still waiting', async () => {
  const done = store.updateTask('a', { completed: true })
  const save = await waitFor('PUT', '/api/tasks/a')
  const read = store.reloadBoardQuiet('p')
  ;(await waitFor('GET', '/api/projects/p/board')).answer(payload([...start(), task('d', { position: 2000 })]))
  await read
  assert.ok(shown('a')!.completedAt, 'ours is still on top')
  assert.deepEqual(ids('todo'), ['a', 'b', 'd'])
  save.answer(task('a', { completedAt: 5, updatedAt: 2 }))
  await done
})

test('a new card is there at once and keeps its id; moving it waits until it is saved', async () => {
  const created = store.createTask('p', 'todo', 'Fresh')
  const id = ids('todo')[2]!
  assert.equal(shown(id)!.title, 'Fresh')
  const moved = store.moveTask(id, 'done', 'c', null)
  assert.deepEqual(ids('done'), ['c', id])
  const post = await waitFor('POST', '/api/projects/p/tasks')
  await settle()
  assert.equal(post.body.id, id)
  assert.equal(calls.length, 0, 'the move has not gone out yet')
  post.answer(task(id, { title: 'Fresh', position: 2000, updatedAt: 2 }))
  await created
  assert.deepEqual(ids('done'), ['c', id], 'the saved card does not jump back')
  ;(await waitFor('PUT', `/api/tasks/${id}`)).answer(task(id, { title: 'Fresh', columnId: 'done', position: 1000, updatedAt: 3 }))
  await moved
  assert.deepEqual(ids('done'), ['c', id])
})

test('a refused new card leaves the board', async () => {
  const created = store.createTask('p', 'todo', 'Fresh')
  assert.equal(ids('todo').length, 3)
  ;(await waitFor('POST', '/api/projects/p/tasks')).refuse()
  await assert.rejects(created)
  assert.deepEqual(ids('todo'), ['a', 'b'])
})

test('delete and its undo both show at once and go out in order', async () => {
  const gone = store.deleteTask('a')
  assert.deepEqual(ids('todo'), ['b'])
  assert.equal(store.subtasks.value.length, 0)
  assert.equal(store.trashedCount.value, 1)
  const back = store.restoreTask('a')
  assert.deepEqual(ids('todo'), ['a', 'b'])
  assert.equal(store.subtasks.value.length, 1)
  assert.equal(store.trashedCount.value, 0)
  ;(await waitFor('DELETE', '/api/tasks/a')).answer({ ok: true, permanent: false })
  await gone
  assert.deepEqual(ids('todo'), ['a', 'b'])
  ;(await waitFor('POST', '/api/tasks/a/restore')).answer({ ok: true, task: task('a', { updatedAt: 3 }), restoredColumn: null })
  await back
  assert.deepEqual(ids('todo'), ['a', 'b'])
  assert.equal(store.trashedCount.value, 0)
})

test('a comment is in the thread at once, stays through a read, and is there once', async () => {
  const load = store.loadComments('a')
  ;(await waitFor('GET', '/api/tasks/a/comments')).answer([])
  ;(await waitFor('GET', '/api/tasks/a/activity')).answer([])
  await load
  const sent = store.addComment('a', 'Hello', 'internal', undefined, { userId: 'u', userName: 'U' })
  assert.deepEqual(store.comments.value.map(c => c.body), ['Hello'])
  const again = store.loadComments('a')
  ;(await waitFor('GET', '/api/tasks/a/comments')).answer([])
  ;(await waitFor('GET', '/api/tasks/a/activity')).answer([])
  await again
  assert.equal(store.comments.value.length, 1)
  const post = await waitFor('POST', '/api/tasks/a/comments')
  post.answer({ ...store.comments.value[0], createdAt: 9 })
  await sent
  assert.equal(store.comments.value.length, 1)
  assert.equal(store.commentCount('a'), 1)
  store.clearComments()
})

test('the flat list shows a tick at once too', async () => {
  const load = store.ensureTasks()
  ;(await waitFor('GET', '/api/tasks')).answer([{ id: 'x', projectId: 'other', projectName: 'O', columnId: 'k', title: 'x', tags: [], completedAt: null, updatedAt: 1 }])
  await load
  const done = store.updateTask('x', { completed: true })
  assert.ok(store.allTasks.value[0]!.completedAt)
  ;(await waitFor('PUT', '/api/tasks/x')).refuse()
  await assert.rejects(done)
  assert.equal(store.allTasks.value[0]!.completedAt, null)
})

// ─── Only what changed ──────────────────────────────────────

const delta = (extra: Record<string, unknown>) => ({ tasks: [], subtasks: [], places: {}, blocked: {}, total: 4, commentCounts: {}, githubBadges: {}, fieldValues: {}, trashedCount: 0, ...extra })

test('news of one task reads that task: the others stay the same objects, and the marks and places follow', async () => {
  const [b, c] = [shown('b'), shown('c')]
  const sync = store.syncTasks('p', ['a'])
  const call = await waitFor('GET', '/api/projects/p/board')
  assert.equal(call.query.tasks, 'a')
  const { tags: _tags, ...small } = task('a', { title: 'Renamed', columnId: 'done', position: 500, updatedAt: 9 })
  call.answer(delta({ tasks: [small], subtasks: [task('s', { parentTaskId: 'a', columnId: 'done' })], places: { a: 500, c: 1000 }, blocked: { b: { blocked: true, blockedBy: ['a'] } }, commentCounts: { a: 3 } }))
  await sync
  assert.equal(shown('a')!.title, 'Renamed')
  assert.deepEqual(shown('a')!.tags, [], 'an empty value the server left out is read as empty')
  assert.deepEqual(ids('done'), ['a', 'c'], 'the card beside it moved over')
  assert.notEqual(shown('c'), c)
  assert.deepEqual(shown('b')!.blockedBy, ['a'])
  assert.equal(shown('b')!.title, b!.title)
  assert.equal(store.commentCount('a'), 3)
  assert.equal(calls.length, 0, 'nothing else is read')
})

test('a value that was cleared elsewhere is cleared here', async () => {
  const set = store.syncTasks('p', ['a'])
  ;(await waitFor('GET', '/api/projects/p/board')).answer(delta({ tasks: [task('a', { dueOn: '2027-01-01', updatedAt: 2 })], subtasks: [task('s', { parentTaskId: 'a' })] }))
  await set
  assert.equal(shown('a')!.dueOn, '2027-01-01')
  const { dueOn: _dueOn, ...small } = task('a', { updatedAt: 3 })
  const cleared = store.syncTasks('p', ['a'])
  ;(await waitFor('GET', '/api/projects/p/board')).answer(delta({ tasks: [small], subtasks: [task('s', { parentTaskId: 'a' })] }))
  await cleared
  assert.equal(shown('a')!.dueOn, undefined)
})

test('a task that is not in the answer is gone, with its subtasks', async () => {
  const sync = store.syncTasks('p', ['a'])
  ;(await waitFor('GET', '/api/projects/p/board')).answer(delta({ total: 2, trashedCount: 1 }))
  await sync
  assert.deepEqual(ids('todo'), ['b'])
  assert.equal(store.subtasks.value.length, 0)
  assert.equal(store.trashedCount.value, 1)
  assert.equal(calls.length, 0)
})

test('a board that missed something else reads itself again', async () => {
  const sync = store.syncTasks('p', ['a'])
  ;(await waitFor('GET', '/api/projects/p/board')).answer(delta({ tasks: [task('a')], subtasks: [task('s', { parentTaskId: 'a' })], total: 9 }))
  await sync
  const full = await waitFor('GET', '/api/projects/p/board')
  assert.equal(full.query.small, '1')
  assert.equal(full.query.tasks, undefined)
})

test('news that crosses a change of ours does not undo it', async () => {
  const sync = store.syncTasks('p', ['a'])
  const early = await waitFor('GET', '/api/projects/p/board')
  const done = store.updateTask('a', { completed: true })
  ;(await waitFor('PUT', '/api/tasks/a')).answer(task('a', { completedAt: 5, updatedAt: 9 }))
  await done
  early.answer(delta({ tasks: [task('a')], subtasks: [task('s', { parentTaskId: 'a' })] }))
  await sync
  assert.equal(shown('a')!.completedAt, 5)
})

test('news of a task on another board changes the flat list alone', async () => {
  const row = (id: string, updatedAt: number) => ({ id, projectId: 'other', projectName: 'O', columnId: 'k', title: id, tags: [], completedAt: null, updatedAt })
  // The list was loaded by the test before; this is the whole read of a list that is.
  const load = store.syncProjects()
  ;(await waitFor('GET', '/api/projects')).answer([])
  const list = await waitFor('GET', '/api/tasks')
  assert.equal(list.query.fields, 'list', 'without the descriptions')
  list.answer([row('x', 2), row('y', 1)])
  ;(await waitFor('GET', '/api/projects/p')).answer({ id: 'p', name: 'P', updatedAt: 1 })
  await load
  const sync = store.syncTasks('other', ['x', 'y'])
  const call = await waitFor('GET', '/api/tasks')
  assert.deepEqual(call.query, { fields: 'list', ids: 'x,y' })
  call.answer([row('y', 5)])
  await sync
  assert.deepEqual(store.allTasks.value.map(task => task.id), ['y'], 'x is gone')
})

test('a description is read once, again when its task changed, and never replaced by an older one', async () => {
  const [one, two] = [store.loadTaskText('a'), store.loadTaskText('a')]
  ;(await waitFor('GET', '/api/tasks/a')).answer({ id: 'a', description: 'first', updatedAt: 1 })
  await Promise.all([one, two])
  await store.loadTaskText('a')
  assert.equal(calls.length, 0)
  const sync = store.syncTasks('p', ['a'])
  ;(await waitFor('GET', '/api/projects/p/board')).answer(delta({ tasks: [task('a', { updatedAt: 7 })], subtasks: [task('s', { parentTaskId: 'a' })] }))
  await sync
  const again = store.loadTaskText('a')
  assert.equal(taskText('a')!.html, 'first', 'the kept one shows in the meantime')
  ;(await waitFor('GET', '/api/tasks/a')).answer({ id: 'a', description: 'second', updatedAt: 7 })
  await again
  const texts = store.ensureTaskTexts()
  ;(await waitFor('GET', '/api/tasks')).answer([{ id: 'a', description: 'old', updatedAt: 3 }])
  await texts
  assert.equal(taskText('a')!.html, 'second')
  const next = store.ensureTaskTexts()
  const call = await waitFor('GET', '/api/tasks')
  assert.deepEqual(call.query, { fields: 'text', since: '3' })
  call.answer([])
  await next
})

test('the queue holds back only what shares a key, and a failure holds back nothing', async () => {
  const order: string[] = []
  const counts: number[] = []
  const queue = createWriteQueue(waiting => counts.push(waiting))
  let release = () => {}
  const first = queue.run(['one'], () => new Promise<void>((_, reject) => {
    order.push('first')
    release = () => reject(new Error('refused'))
  }))
  const note = (name: string) => () => Promise.resolve(order.push(name))
  const second = queue.run(['one', 'two'], note('second'))
  const other = queue.run(['three'], note('other'))
  await other
  assert.deepEqual(order, ['first', 'other'])
  release()
  await assert.rejects(first)
  await second
  await settle()
  assert.deepEqual(order, ['first', 'other', 'second'])
  assert.equal(counts.at(-1), 0)
})

test('the slot matches the server\'s rule', async () => {
  const rows = [{ id: 'a', position: 0 }, { id: 'b', position: 1000 }, { id: 'c', position: 1001 }]
  assert.equal(slotBetween(rows, 'a', 'c'), 500, 'the hidden card between them is not landed on')
  assert.equal(slotBetween(rows, null, 'a'), -1000)
  assert.equal(slotBetween(rows, 'c', null), 2001)
  assert.equal(slotBetween(rows, null, null), 2001)
  assert.equal(slotBetween([], null, null), 0)
  const tight = slotBetween(rows, 'b', 'c')
  assert.ok(tight > 1000 && tight < 1001, 'the order holds on screen until the server has spread the list')
})

test('a browser-made id has the form the server takes, and nothing else is taken', async () => {
  autoImports.createError ??= (input: { message: string }) => new Error(input.message)
  const { newRowIdFrom, requireInserted } = await import('../server/utils/clientIds')
  const id = newRowId()
  assert.equal(newRowIdFrom(id, () => 'x'), id)
  assert.equal(newRowIdFrom(undefined, () => 'fresh'), 'fresh')
  for (const bad of ['', 'short', '../../etc/passwd-aaaa', 'A'.repeat(20), 'a'.repeat(33), 5, {}]) {
    assert.throws(() => newRowIdFrom(bad, () => 'x'))
  }
  assert.throws(() => requireInserted(undefined))
  assert.equal(new Set(Array.from({ length: 1000 }, newRowId)).size, 1000)
})
