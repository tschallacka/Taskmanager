// A workspace is a permission, not a place to be: what a person may open does not depend on which workspace is open. The
// owner's rule of 2026-12-29. Runs the list, the task list and requireProject against the database, with each workspace open
// in turn. Needs the test database and the Nuxt aliases. Run:
//   TSX_TSCONFIG_PATH=.nuxt/tsconfig.server.json DATABASE_URL=postgresql://arnotes@localhost:55433/arnotes_test_<key> node --import tsx --test --test-force-exit tests/no-workspace-switch.test.ts
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createError, getQuery, getRequestHeader, readBody } from 'h3'
import { eq, inArray } from 'drizzle-orm'

// Nitro provides these as globals; the route files use them without importing.
let body: Record<string, unknown> = {}
Object.assign(globalThis, {
  createError,
  getRequestHeader: (event: { headers?: Headers }, name: string) => event.headers ? event.headers.get(name) ?? undefined : getRequestHeader(event as never, name as never),
  getQuery: (event: { query?: Record<string, string> }) => event.query ?? getQuery(event as never),
  readBody: (event: { posted?: boolean }) => event.posted ? Promise.resolve(body) : readBody(event as never),
  getRouterParam: (event: { params?: Record<string, string> }, name: string) => event.params?.[name],
  defineEventHandler: (fn: unknown) => fn
})

const { db } = await import('../server/db')
const schema = await import('../server/db/schema')
const { customerMembers, customerProjects, customers, member, organization, projectColumns, projectGuests, projectTasks, projects, user } = schema
const { requireProject, requireTask } = await import('../server/utils/projects')
const { requireCustomer, requireOrgStaff } = await import('../server/utils/customers')
const { startingTeamOf } = await import('../server/utils/workspaces')
const { publishFromEvent, subscribePeer, unsubscribePeer, workspaceTopic } = await import('../server/utils/realtime')
type Handler = (event: unknown) => Promise<unknown>
const listRoute = (await import('../server/api/projects')).default as unknown as Handler
const tasksRoute = (await import('../server/api/tasks.get')).default as unknown as Handler

const tag = randomBytes(4).toString('hex')
const id = (name: string) => `nws-${tag}-${name}`
const now = Date.now()

const both = id('both') // in team A and team B, with a board of their own
const onlyA = id('only-a') // in team A, and a contact of a customer of team B
const guest = id('guest') // in no team, a guest on a board of team B
const outsider = id('outsider')
const people = [both, onlyA, guest, outsider]
const teamA = id('team-a')
const teamB = id('team-b')
const board = { a: id('board-a'), b: id('board-b'), second: id('board-second'), closed: id('board-closed'), own: id('board-own') }
const customer = id('customer')
const firstCustomer = id('first-customer')

const eventOf = (userId: string, open: string | null, extra: Record<string, unknown> = {}) => ({
  method: 'GET',
  headers: new Headers(),
  query: {},
  context: { session: { user: { id: userId }, session: { activeOrganizationId: open } } },
  ...extra
}) as unknown as Parameters<typeof requireProject>[0]
const notFound = (e: { statusCode?: number }) => e.statusCode === 404
const mine = (rows: { id: string }[]) => rows.map(row => row.id).filter(rowId => rowId.includes(tag)).sort()

before(async () => {
  const at = new Date()
  await db.insert(user).values(people.map(u => ({ id: u, name: u, email: `${u}@arnotes.test`, emailVerified: true, createdAt: at, updatedAt: at })))
  await db.insert(organization).values([teamA, teamB].map(t => ({ id: t, name: t, slug: t, createdAt: at })))
  await db.insert(member).values([
    { id: id('m1'), organizationId: teamB, userId: both, role: 'owner', createdAt: new Date(now - 1000) },
    { id: id('m2'), organizationId: teamA, userId: both, role: 'member', createdAt: at },
    { id: id('m3'), organizationId: teamA, userId: onlyA, role: 'owner', createdAt: at }
  ])
  await db.insert(customers).values([customer, firstCustomer].map(c => ({ id: c, organizationId: teamB, name: c, createdAt: now, updatedAt: now })))
  await db.insert(customerMembers).values({ id: id('cm'), customerId: customer, userId: onlyA, createdAt: now })
  const row = (boardId: string, userId: string, teamId: string | null, customerId: string | null = null) =>
    ({ id: boardId, userId, teamId, customerId, name: boardId, createdAt: now, updatedAt: now })
  await db.insert(projects).values([
    row(board.a, onlyA, teamA),
    row(board.b, both, teamB, customer),
    // Filed under another customer first, and shared with this one too.
    row(board.second, both, teamB, firstCustomer),
    row(board.closed, both, teamB),
    row(board.own, both, null)
  ])
  await db.insert(customerProjects).values({ id: id('cp'), customerId: customer, projectId: board.second, createdAt: now })
  await db.insert(projectGuests).values({ id: id('g1'), projectId: board.b, userId: guest, role: 'editor', allowedDomain: null, addedBy: both, createdAt: now })
  await db.insert(projectColumns).values(Object.values(board).map(b => ({ id: `${b}-c`, projectId: b, name: 'To do', position: 0, createdAt: now })))
  await db.insert(projectTasks).values(Object.values(board).flatMap(b => (['internal', 'customer'] as const).map((visibility, i) => (
    { id: `${b}-${visibility}`, projectId: b, columnId: `${b}-c`, title: visibility, visibility, position: i * 1000, createdAt: now, updatedAt: now }
  ))))
})

after(async () => {
  await db.delete(projects).where(inArray(projects.userId, people))
  await db.delete(organization).where(inArray(organization.id, [teamA, teamB]))
  await db.delete(user).where(inArray(user.id, people))
  await db.$client.end()
})

test('a member of two teams opens and changes a board of either, whichever is open', async () => {
  for (const open of [teamA, teamB, null]) {
    for (const boardId of [board.a, board.b, board.own]) {
      const opened = await requireProject(eventOf(both, open, { method: 'PUT' }), boardId)
      assert.equal(opened.audience, 'staff')
      assert.equal(opened.readOnly, false)
    }
    assert.equal((await requireTask(eventOf(both, open), `${board.a}-internal`)).task.id, `${board.a}-internal`)
  }
})

test('a contact of a customer reads the shared boards with their own team open, and only what is shared', async () => {
  for (const open of [teamA, null]) {
    for (const boardId of [board.b, board.second]) {
      assert.equal((await requireProject(eventOf(onlyA, open), boardId)).audience, 'customer')
      await assert.rejects(requireTask(eventOf(onlyA, open), `${boardId}-internal`), notFound)
      assert.equal((await requireTask(eventOf(onlyA, open), `${boardId}-customer`)).task.id, `${boardId}-customer`)
    }
    await assert.rejects(requireProject(eventOf(onlyA, open), board.closed), notFound)
    await assert.rejects(requireProject(eventOf(onlyA, open), board.own), notFound)
  }
})

test('an open workspace the person is not in gives nothing', async () => {
  for (const boardId of Object.values(board)) await assert.rejects(requireProject(eventOf(outsider, teamB), boardId), notFound)
  assert.deepEqual(mine(await listRoute(eventOf(outsider, teamB)) as { id: string }[]), [])
  assert.equal((await requireProject(eventOf(guest, teamB), board.b)).audience, 'customer', 'a guest stays a guest')
  await assert.rejects(requireProject(eventOf(guest, teamB), board.closed), notFound)
})

test('the list holds every board, says where each one lives, and is the same in each workspace', async () => {
  for (const open of [teamA, teamB, null]) {
    const list = await listRoute(eventOf(both, open)) as { id: string, teamId: string | null, teamName: string | null, audience: string }[]
    assert.deepEqual(mine(list), Object.values(board).sort())
    assert.equal(list.find(row => row.id === board.a)?.teamName, teamA)
    assert.equal(list.find(row => row.id === board.own)?.teamName, null)
    assert.ok(list.every(row => row.audience === 'staff'))
  }
  const contact = await listRoute(eventOf(onlyA, teamA)) as { id: string, audience: string, teamName?: string }[]
  assert.deepEqual(mine(contact), [board.a, board.b, board.second].sort())
  assert.equal(contact.find(row => row.id === board.b)?.audience, 'customer')
  assert.equal(contact.find(row => row.id === board.b)?.teamName, undefined, 'the other team is not named to a contact')
})

test('the task list never holds an internal task of a board that is only shared', async () => {
  for (const open of [teamA, null]) {
    const rows = await tasksRoute(eventOf(onlyA, open)) as { id: string }[]
    assert.deepEqual(mine(rows), [`${board.a}-internal`, `${board.a}-customer`, `${board.b}-customer`, `${board.second}-customer`].sort())
  }
})

test('a new project goes in the workspace that is named, and never in a team the person is not in', async () => {
  const post = (userId: string, open: string | null) => listRoute(eventOf(userId, open, { method: 'POST', posted: true })) as Promise<{ id: string, teamId: string | null }>
  body = { name: 'named', teamId: teamA }
  assert.equal((await post(both, teamB)).teamId, teamA)
  body = { name: 'personal', teamId: null }
  assert.equal((await post(both, teamB)).teamId, null)
  body = { name: 'open one' }
  assert.equal((await post(both, teamB)).teamId, teamB)
  body = { name: 'not mine', teamId: teamB }
  await assert.rejects(post(onlyA, teamA), (e: { statusCode?: number }) => e.statusCode === 403)
})

test('customers go by the team they belong to: a member reads them, an owner manages them, nobody else finds them', async () => {
  assert.equal((await requireCustomer(eventOf(both, teamA), customer, { manage: true })).customer.id, customer)
  await assert.rejects(requireCustomer(eventOf(onlyA, teamA), customer), notFound)
  assert.equal((await requireOrgStaff(eventOf(both, null), { organizationId: teamA })).canManage, false)
  await assert.rejects(requireOrgStaff(eventOf(both, teamB), { manage: true, organizationId: teamA }), (e: { statusCode?: number }) => e.statusCode === 403)
  await assert.rejects(requireOrgStaff(eventOf(onlyA, teamA), { organizationId: teamB }), (e: { statusCode?: number }) => e.statusCode === 403)
})

test('news of a board goes to the team the board is in, not to the one the writer has open', async () => {
  const heard: Record<string, string[]> = { a: [], b: [] }
  const peer = (name: string) => ({ send: (data: string) => heard[name]!.push(data) }) as unknown as Parameters<typeof subscribePeer>[0]
  const [a, b] = [peer('a'), peer('b')]
  subscribePeer(a, workspaceTopic(onlyA, teamA), 'tab-a', onlyA)
  subscribePeer(b, workspaceTopic(both, teamB), 'tab-b', both)
  try {
    await publishFromEvent(eventOf(both, teamA), { type: 'resource', projectId: board.b, resource: 'messages' })
    await publishFromEvent(eventOf(both, teamA), { type: 'board', projectId: board.b, taskIds: ['t'] })
    await publishFromEvent(eventOf(both, teamA), { type: 'projects', projectId: 'gone' }, { userId: both, teamId: teamB })
    assert.equal(heard.a!.length, 0)
    assert.equal(heard.b!.length, 3)
    assert.match(heard.b![1]!, /taskIds/)
  } finally {
    unsubscribePeer(a)
    unsubscribePeer(b)
  }
})

test('a new session starts in the first team, or in the personal workspace for someone with boards of their own', async () => {
  assert.equal(await startingTeamOf(onlyA), teamA)
  assert.equal(await startingTeamOf(both), null)
  assert.equal(await startingTeamOf(guest), null)
  await db.update(projects).set({ archivedAt: now }).where(eq(projects.userId, both))
  assert.equal(await startingTeamOf(both), teamB, 'the team joined first')
})
