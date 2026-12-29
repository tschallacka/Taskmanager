// The small board and the answer for a few changed tasks (server/utils/boardRows.ts, boardChanges.ts), and who is told which
// task changed (realtime.ts). Needs a database and the Nuxt aliases:
//   TSX_TSCONFIG_PATH=.nuxt/tsconfig.server.json DATABASE_URL=postgresql://arnotes@localhost:55433/arnotes_test node --import tsx --test --test-force-exit tests/small-board-db.test.ts
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createError } from 'h3'
import { eq } from 'drizzle-orm'

Object.assign(globalThis, { createError })

const { db } = await import('../server/db')
const { customers, organization, projectColumns, projects, projectTasks, taskComments, taskDependencies, user } = await import('../server/db/schema')
const { boardChanges } = await import('../server/utils/boardChanges')
const { askedTaskIds, liveRows, smallTask } = await import('../server/utils/boardRows')
const { publish, subscribePeer, unsubscribePeer, customerTopic, guestTopic, publicProjectTopic, workspaceTopic } = await import('../server/utils/realtime')

const tag = randomBytes(4).toString('hex')
const id = (name: string) => `sbt-${tag}-${name}`
const now = Date.now()
const board = id('board'), team = id('team'), owner = id('owner'), customer = id('customer')
const todo = id('todo'), done = id('done')
const [card, beside, hidden, waits, gone, sub, deep] = ['card', 'beside', 'hidden', 'waits', 'gone', 'sub', 'deep'].map(id) as [string, string, string, string, string, string, string]

const row = (taskId: string, position: number, extra: Partial<typeof projectTasks.$inferInsert> = {}) => ({
  id: taskId, projectId: board, columnId: todo, title: taskId, position, createdAt: now, updatedAt: now, ...extra
})

before(async () => {
  const at = new Date()
  await db.insert(user).values({ id: owner, name: owner, email: `${owner}@arnotes.test`, emailVerified: true, createdAt: at, updatedAt: at })
  await db.insert(organization).values({ id: team, name: team, slug: team, createdAt: at })
  await db.insert(customers).values({ id: customer, name: customer, organizationId: team, createdAt: now, updatedAt: now })
  await db.insert(projects).values({ id: board, name: board, userId: owner, teamId: team, customerId: customer, createdAt: now, updatedAt: now })
  await db.insert(projectColumns).values([{ id: todo, projectId: board, name: 'To do', position: 0, createdAt: now }, { id: done, projectId: board, name: 'Done', position: 1000, createdAt: now }])
  await db.insert(projectTasks).values([
    row(card, 0, { description: `<p>Some <b>words</b></p><img src="/api/attachments/tasks/x/a.png">${'long '.repeat(200)}`, tags: ['bug'], createdBy: owner }),
    row(beside, 1000),
    row(hidden, 2000, { visibility: 'internal' }),
    row(waits, 0, { columnId: done }),
    row(gone, 3000, { deletedAt: now, deletedVia: 'ui' })
  ])
  await db.insert(projectTasks).values(row(sub, 0, { parentTaskId: card, description: '<p>sub text</p>' }))
  await db.insert(projectTasks).values(row(deep, 0, { parentTaskId: sub }))
  await db.insert(taskComments).values([
    { id: id('c1'), taskId: card, userId: owner, body: 'open', visibility: 'customer', createdAt: now },
    { id: id('c2'), taskId: card, userId: owner, body: 'team', visibility: 'internal', createdAt: now }
  ])
  await db.insert(taskDependencies).values({ id: id('dep'), blockedTaskId: waits, blockerTaskId: hidden, createdBy: owner, createdAt: now })
})

after(async () => {
  await db.delete(projects).where(eq(projects.id, board))
  await db.delete(customers).where(eq(customers.id, customer))
  await db.delete(organization).where(eq(organization.id, team))
  await db.delete(user).where(eq(user.id, owner))
})

const staff = () => boardChanges({ id: board, audience: 'staff' }, [card])

test('a small row has what the card draws and no description, and leaves empty values out', async () => {
  const [full] = await db.select().from(projectTasks).where(eq(projectTasks.id, card))
  const small = smallTask(full!) as Record<string, unknown>
  assert.equal('description' in small, false)
  assert.equal('createdBy' in small, false)
  assert.equal('dueOn' in small, false)
  assert.deepEqual(small.tags, ['bug'])
  const shown = small.card as { snippet: string, images: string[] }
  assert.match(shown.snippet, /^Some words/)
  assert.equal(shown.snippet.length, 160)
  assert.deepEqual(shown.images, ['/api/attachments/tasks/x/a.png'])
  const [line] = await db.select().from(projectTasks).where(eq(projectTasks.id, sub))
  assert.equal('card' in smallTask(line!), false, 'a subtask shows no words of its description')
})

test('a changed task comes with everything under it, its neighbours\' places, the waiting tasks and the count', async () => {
  const answer = await staff()
  assert.deepEqual(answer.tasks.map(t => t.id), [card])
  assert.deepEqual(answer.subtasks.map(t => t.id).sort(), [sub, deep].sort())
  assert.equal(JSON.stringify(answer).includes('sub text'), false, 'no description travels')
  assert.deepEqual(answer.places, { [card]: 0, [beside]: 1000, [hidden]: 2000, [sub]: 0, [deep]: 0 })
  assert.deepEqual(answer.blocked, { [waits]: { blocked: true, blockedBy: [hidden] } })
  assert.equal(answer.total, 6)
  assert.equal(answer.trashedCount, 1)
  assert.equal(answer.commentCounts[card], 2)
})

test('a customer gets nothing internal: not the task, its place, its id as a blocker, the comment or the trash', async () => {
  const answer = await boardChanges({ id: board, audience: 'customer' }, [card, hidden])
  assert.equal(JSON.stringify(answer).includes(hidden), false)
  assert.deepEqual(answer.tasks.map(t => t.id), [card])
  assert.equal(answer.blocked[waits]!.blocked, true)
  assert.equal(answer.total, 5)
  assert.equal(answer.trashedCount, 0)
  assert.equal(answer.commentCounts[card], 1)
})

test('a trashed task, and one from another board, are simply not in the answer', async () => {
  const answer = await boardChanges({ id: board, audience: 'staff' }, [gone, id('elsewhere')])
  assert.deepEqual([answer.tasks, answer.subtasks, answer.total], [[], [], 6])
})

test('subtasks of a trashed card are not live, at any depth', () => {
  const rows = [{ id: 'a', parentTaskId: null, deletedAt: 1 }, { id: 'b', parentTaskId: 'a', deletedAt: null }, { id: 'c', parentTaskId: 'b', deletedAt: null }, { id: 'd', parentTaskId: 'missing', deletedAt: null }]
  assert.deepEqual(liveRows(rows).subtasks, [])
})

test('a request names one to fifty tasks, else the whole board is meant', () => {
  assert.deepEqual(askedTaskIds('a,b,a'), ['a', 'b'])
  for (const value of [undefined, '', ',', Array.from({ length: 51 }, (_, i) => `t${i}`).join(',')]) assert.equal(askedTaskIds(value), null)
})

test('only the board\'s own team is told which task changed', async () => {
  const heard = new Map<string, unknown[]>()
  const peers = Object.entries({
    team: workspaceTopic(owner, team), contact: customerTopic(customer), guest: guestTopic(board), link: publicProjectTopic(board)
  }).map(([name, topic]) => {
    heard.set(name, [])
    const peer = { send: (text: string) => heard.get(name)!.push(JSON.parse(text)) } as unknown as Parameters<typeof subscribePeer>[0]
    subscribePeer(peer, topic, null, name === 'link' ? null : name)
    return peer
  })
  try {
    await publish(workspaceTopic(owner, team), { type: 'board', projectId: board, taskIds: [hidden] })
    assert.deepEqual(heard.get('team'), [{ type: 'board', projectId: board, taskIds: [hidden] }])
    for (const name of ['contact', 'guest', 'link']) assert.deepEqual(heard.get(name), [{ type: 'board', projectId: board }], name)
  } finally {
    for (const peer of peers) unsubscribePeer(peer)
  }
})
