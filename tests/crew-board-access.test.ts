// What a crew may reach on the real board it works on: it reads it, sees every task on it, and
// writes nothing. Needs the dev database and the Nuxt aliases the tool modules import. Run:
//   TSX_TSCONFIG_PATH=.nuxt/tsconfig.server.json DATABASE_URL=postgresql://arnotes:arnotes@localhost:5433/arnotes node --import tsx --test tests/crew-board-access.test.ts
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createError } from 'h3'
import { eq, inArray } from 'drizzle-orm'

// Nitro provides createError as a global; the helpers under test expect it.
Object.assign(globalThis, { createError })

const { db } = await import('../server/db')
const schema = await import('../server/db/schema')
const { allowCrews } = await import('./helpers/crewLevels')
const { crews, member, organization, projectColumns, projectTasks, projects, user } = schema
const { attachCrew } = await import('../server/utils/crewBoards')
const { GRANT_READABLE_TOOLS, isStaffOfShadowedBoard, mayUseReadGrant, readGrantedBoardIds, shadowBoardForStaff } = await import('../server/utils/crewBoardAccess')
const { boardFilter, audienceOf } = await import('../server/utils/mcpAccess')
const { MCP_TOOLS } = await import('../server/utils/mcpRegistry')
const { requireProject } = await import('../server/utils/projects')

const tag = randomBytes(4).toString('hex')
const id = (name: string) => `tca-${tag}-${name}`
const now = Date.now()

const boss = id('boss')
const realAdmin = id('real-admin') // an admin of the real board's team only
const crewMember = id('crew-member')
const stranger = id('stranger')
const realTeam = id('real-team')
const crewTeam = id('crew-team')
const crewId = id('crew')
const realBoard = id('real')
const otherBoard = id('other')
const column = id('column')
const task = id('task')

const scopes = ['boards:read', 'boards:write'] as ('boards:read' | 'boards:write')[]
// The owner's workspaces, as the key's server-side context carries them (memberships are per user).
const memberOf: Record<string, string[]> = { [boss]: [realTeam, crewTeam], [crewMember]: [crewTeam], [stranger]: [] }
const keyOf = (userId: string, teamId: string, projectId: string | null = null) =>
  ({ keyId: 'k', keyName: 'k', userId, teamId, customerId: null, projectId, scopes, reach: projectId ? { allBoards: false, workspaceTeamIds: [], boardIds: [projectId] } : { allBoards: false, workspaceTeamIds: [teamId], boardIds: [] }, memberTeamIds: memberOf[userId] ?? [] })
const tool = (name: string) => MCP_TOOLS.find(t => t.name === name)!

let shadowBoard = ''

before(async () => {
  const at = new Date()
  await db.insert(user).values([boss, realAdmin, crewMember, stranger].map(u => ({ id: u, name: u, email: `${u}@arnotes.test`, emailVerified: true, createdAt: at, updatedAt: at })))
  await db.insert(organization).values([realTeam, crewTeam].map(t => ({ id: t, name: t, slug: t, createdAt: at })))
  await db.insert(member).values([
    { id: id('m1'), organizationId: realTeam, userId: boss, role: 'owner', createdAt: at },
    { id: id('m2'), organizationId: crewTeam, userId: boss, role: 'owner', createdAt: at },
    { id: id('m3'), organizationId: crewTeam, userId: crewMember, role: 'member', createdAt: at },
    { id: id('m4'), organizationId: realTeam, userId: realAdmin, role: 'admin', createdAt: at }
  ])
  await db.insert(crews).values({ id: crewId, slug: `tca-${tag}`, name: 'Access crew', teamId: crewTeam, createdBy: boss, createdAt: now })
  await db.update(user).set({ crewId }).where(eq(user.id, crewMember))
  await db.insert(projects).values([
    { id: realBoard, userId: boss, teamId: realTeam, name: 'Real board', createdAt: now, updatedAt: now },
    { id: otherBoard, userId: boss, teamId: realTeam, name: 'Other board', createdAt: now, updatedAt: now }
  ])
  await db.insert(projectColumns).values({ id: column, projectId: realBoard, name: 'To do', position: 0, createdAt: now })
  // An internal task: a customer would not see it, and the crew has to.
  await db.insert(projectTasks).values({ id: task, projectId: realBoard, columnId: column, title: 'Secret internal task', visibility: 'internal', position: 0, createdAt: now, updatedAt: now })
  await allowCrews(boss, realTeam, [realBoard])
  const link = await attachCrew({ crew: (await db.select().from(crews).where(eq(crews.id, crewId)))[0]!, projectId: realBoard, teamId: realTeam, userId: boss })
  shadowBoard = link.shadowProjectId
})

after(async () => {
  const shadows = await db.select({ id: projects.id }).from(projects).where(eq(projects.teamId, crewTeam))
  await db.delete(projects).where(inArray(projects.id, [...shadows.map(s => s.id), realBoard, otherBoard]))
  await db.delete(organization).where(inArray(organization.id, [realTeam, crewTeam]))
  await db.delete(user).where(inArray(user.id, [boss, realAdmin, crewMember, stranger]))
  await db.$client.end()
})

const boardIds = async (context: ReturnType<typeof keyOf> & { readGrantedBoardIds?: string[] }) =>
  (await db.select({ id: projects.id }).from(projects).where(await boardFilter(context))).map(r => r.id).filter(b => [realBoard, otherBoard, shadowBoard].includes(b)).sort()

test('only a crew account has a read reach, and only on the boards its crew was given', async () => {
  assert.deepEqual(await readGrantedBoardIds(keyOf(crewMember, crewTeam)), [realBoard])
  // The real board's staff read its shadow board; they have no read reach on the real board beyond their own.
  assert.deepEqual(await readGrantedBoardIds(keyOf(boss, realTeam)), [shadowBoard])
  assert.deepEqual(await readGrantedBoardIds({ ...keyOf(stranger, realTeam), teamId: null }), [])
})

test('a key limited to the shadow board reads only the real board that shadow is linked to', async () => {
  assert.deepEqual(await readGrantedBoardIds(keyOf(crewMember, crewTeam, shadowBoard)), [realBoard])
  assert.deepEqual(await readGrantedBoardIds(keyOf(crewMember, crewTeam, otherBoard)), [])
  assert.deepEqual(await readGrantedBoardIds({ ...keyOf(crewMember, crewTeam), customerId: 'some-customer' }), [])
})

test('without the grant the real board is not found; with it the board resolves', async () => {
  const plain = keyOf(crewMember, crewTeam)
  assert.deepEqual(await boardIds(plain), [shadowBoard])
  assert.deepEqual(await boardIds({ ...plain, readGrantedBoardIds: [realBoard] }), [realBoard, shadowBoard].sort())
  // A grant is for one board: the team's other boards stay out of reach.
  assert.ok(!(await boardIds({ ...plain, readGrantedBoardIds: [realBoard] })).includes(otherBoard))
})

test('a granted board counts as the team own for the crew, so it sees internal tasks', async () => {
  const granted = { ...keyOf(crewMember, crewTeam), readGrantedBoardIds: [realBoard] }
  assert.equal(audienceOf(granted, { id: realBoard, userId: boss, teamId: realTeam }), 'staff')
  // Without the grant, or for a board that is not granted, it is a customer's view.
  assert.equal(audienceOf(keyOf(crewMember, crewTeam), { id: realBoard, userId: boss, teamId: realTeam }), 'customer')
  assert.equal(audienceOf(granted, { id: otherBoard, userId: boss, teamId: realTeam }), 'customer')
})

test('get_task reads an internal task on the real board with the grant, and cannot find it without', async () => {
  const withGrant = { ...keyOf(crewMember, crewTeam), readGrantedBoardIds: [realBoard] }
  const read = await tool('get_task').handler({ id: task }, withGrant) as { title?: string, task?: { title?: string } }
  assert.match(JSON.stringify(read), /Secret internal task/)
  // Without the grant the real board is not reached: the refusal names the reason and the shadow board (mcp-board-roles.test.ts).
  await assert.rejects(tool('get_task').handler({ id: task }, keyOf(crewMember, crewTeam)), /is the real board your crew reads/)
})

test('a write tool is never given the grant, and neither is a read that exposes secrets', () => {
  for (const name of ['create_task', 'update_task', 'move_task', 'post_task_update', 'create_column', 'update_board', 'link_github', 'log_time', 'get_project_env', 'list_project_secrets', 'list_rules', 'list_time', 'my_tasks']) {
    assert.equal(mayUseReadGrant(tool(name)), false, name)
  }
  for (const name of GRANT_READABLE_TOOLS) {
    assert.ok(tool(name), `${name} exists`)
    assert.equal(tool(name).readOnly, true, `${name} is a read`)
    assert.equal(mayUseReadGrant(tool(name)), true, name)
  }
})

test('a write on the real board with the key of a crew member is refused: the reason and the shadow board are named', async () => {
  // The dispatcher gives a write tool the key as it is, with no grant. The refusal says why (mcp-board-roles.test.ts).
  await assert.rejects(
    tool('create_task').handler({ board: realBoard, column: 'To do', title: 'Sneaky' }, keyOf(crewMember, crewTeam)),
    /is the real board your crew reads; it never writes there/
  )
  const rows = await db.select({ id: projectTasks.id }).from(projectTasks).where(eq(projectTasks.projectId, realBoard))
  assert.equal(rows.length, 1)
})

// ─── The staff of the real board reading the crew's shadow board (browser and key) ───

const eventOf = (userId: string, activeTeamId: string | null, method = 'GET') =>
  ({ method, context: { session: { user: { id: userId }, session: { activeOrganizationId: activeTeamId } } } }) as unknown as Parameters<typeof requireProject>[0]

test('the staff of the real board who are not in the crew\'s team open its shadow board, read-only and as staff', async () => {
  const opened = await requireProject(eventOf(realAdmin, realTeam), shadowBoard)
  assert.equal(opened.id, shadowBoard)
  assert.equal(opened.readOnly, true)
  assert.equal(opened.audience, 'staff')
})

test('someone in both teams works on the shadow board as on any board of theirs, whichever team is open', async () => {
  for (const open of [realTeam, crewTeam, null]) {
    assert.equal((await requireProject(eventOf(boss, open, 'POST'), shadowBoard)).readOnly, false)
  }
})

test('every request that is not a read is refused on a shadow board', async () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    await assert.rejects(requireProject(eventOf(realAdmin, realTeam, method), shadowBoard), (e: { statusCode?: number }) => e.statusCode === 403, method)
  }
})

test('the instance admin may load a backup into a shadow board: only where the route asks for it, and only for the admin', async () => {
  const refused = (e: { statusCode?: number }) => e.statusCode === 403
  // A team admin who is not the instance admin is refused even where the import route asks for the exception.
  await assert.rejects(requireProject(eventOf(realAdmin, realTeam, 'POST'), shadowBoard, { instanceAdminMayWrite: true }), refused)
  await db.update(user).set({ isInstanceAdmin: true }).where(eq(user.id, realAdmin))
  try {
    const opened = await requireProject(eventOf(realAdmin, realTeam, 'POST'), shadowBoard, { instanceAdminMayWrite: true })
    assert.equal(opened.id, shadowBoard)
    assert.equal(opened.readOnly, false)
    assert.equal(opened.audience, 'staff')
    // Every other route stays closed to the admin too: without the option nothing changes.
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      await assert.rejects(requireProject(eventOf(realAdmin, realTeam, method), shadowBoard), refused, method)
    }
    // And reading stays read-only.
    assert.equal((await requireProject(eventOf(realAdmin, realTeam), shadowBoard, { instanceAdminMayWrite: true })).readOnly, true)
  } finally {
    await db.update(user).set({ isInstanceAdmin: false }).where(eq(user.id, realAdmin))
  }
})

test('a board of the team still opens normally, with full access', async () => {
  const own = await requireProject(eventOf(boss, realTeam, 'POST'), realBoard)
  assert.equal(own.readOnly, false)
  assert.equal(own.audience, 'staff')
})

test('nobody else reaches a shadow board: not another team, not a person with no team, not a contact', async () => {
  const notFound = (e: { statusCode?: number }) => e.statusCode === 404
  // The stranger belongs to no team at all (a customer contact has none either): no shadow board.
  await assert.rejects(requireProject(eventOf(stranger, null), shadowBoard), notFound)
  await assert.rejects(requireProject(eventOf(stranger, realTeam), shadowBoard), notFound)
  // The crew's own team is not the real board's team: its members use the normal path, full access.
  assert.equal((await requireProject(eventOf(crewMember, crewTeam, 'POST'), shadowBoard)).readOnly, false)
  assert.equal(await shadowBoardForStaff([realTeam], otherBoard), undefined)
  assert.equal(await shadowBoardForStaff([], shadowBoard), undefined)
})

test('files of a shadow board are served to the staff of the real board, and to nobody outside', async () => {
  assert.equal(await isStaffOfShadowedBoard(boss, shadowBoard), true)
  assert.equal(await isStaffOfShadowedBoard(stranger, shadowBoard), false)
  assert.equal(await isStaffOfShadowedBoard(boss, otherBoard), false)
})

test('a team key of the real board team reads its shadow boards; a key limited to one board does not', async () => {
  assert.ok((await readGrantedBoardIds(keyOf(boss, realTeam))).includes(shadowBoard))
  assert.deepEqual(await readGrantedBoardIds(keyOf(boss, realTeam, otherBoard)), [])
  // The crew team is nobody's real team: a key there gains nothing from this rule.
  assert.ok(!(await readGrantedBoardIds(keyOf(boss, crewTeam))).includes(shadowBoard))
})
