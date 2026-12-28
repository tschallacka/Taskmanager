// A change of a project's customer ends the access it takes away: "Team only" ends every customer's, another customer ends the
// previous one's. Before, the share row stayed and the contacts went on reading the board. Needs the test database. Run:
//   TSX_TSCONFIG_PATH=.nuxt/tsconfig.server.json DATABASE_URL=postgresql://arnotes@localhost:55433/<test db> node --import tsx --test tests/customer-access-ends-db.test.ts
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'

const { db } = await import('../server/db')
const { customers, organization, projects, user } = await import('../server/db/schema')
const { endCustomerAccess, shareProjectsWith } = await import('../server/utils/projectCustomerInvite')
const { projectsSharedWith } = await import('../server/utils/customerProjects')

const tag = randomBytes(4).toString('hex')
const id = (name: string) => `end-${tag}-${name}`
const now = Date.now()
const owner = id('owner')
const team = id('team')
const first = id('first')
const second = id('second')
const third = id('third')
const boards = [id('a'), id('b'), id('c')]

const seenBy = async (customer: string) => (await projectsSharedWith(customer)).map(row => row.id)

// The route's two steps: end the access, then write the project row.
async function setCustomer(board: string, next: string | null) {
  const [row] = await db.select({ customerId: projects.customerId }).from(projects).where(eq(projects.id, board))
  await endCustomerAccess(board, row!.customerId, next)
  await db.update(projects).set({ customerId: next }).where(eq(projects.id, board))
}

before(async () => {
  const at = new Date(now)
  await db.insert(user).values({ id: owner, name: owner, email: `${owner}@staff.test`, emailVerified: true, createdAt: at, updatedAt: at })
  await db.insert(organization).values({ id: team, name: 'Ends team', slug: team, createdAt: at })
  await db.insert(customers).values([first, second, third].map(customer => ({ id: customer, organizationId: team, name: customer, createdAt: now, updatedAt: now })))
  await db.insert(projects).values(boards.map(board => ({ id: board, userId: owner, teamId: team, name: board, createdAt: now, updatedAt: now })))
})

after(async () => {
  await db.delete(projects).where(inArray(projects.id, boards))
  await db.delete(customers).where(inArray(customers.id, [first, second, third]))
  await db.delete(organization).where(eq(organization.id, team))
  await db.delete(user).where(eq(user.id, owner))
  await db.$client.end()
})

test('Team only ends the access of every customer the project was shared with', async () => {
  const board = boards[0]!
  await shareProjectsWith(first, [board], now)
  await shareProjectsWith(second, [board], now)
  assert.deepEqual(await seenBy(first), [board])
  await setCustomer(board, null)
  assert.deepEqual(await seenBy(first), [])
  assert.deepEqual(await seenBy(second), [])
})

test('Team only, chosen again, ends a share left behind by an earlier version', async () => {
  const board = boards[1]!
  await shareProjectsWith(first, [board], now)
  await db.update(projects).set({ customerId: null }).where(eq(projects.id, board))
  assert.deepEqual(await seenBy(first), [board], 'the state the earlier versions left')
  await setCustomer(board, null)
  assert.deepEqual(await seenBy(first), [])
})

test('another customer ends the previous one\'s access; a customer it was also shared with keeps it', async () => {
  const board = boards[2]!
  await shareProjectsWith(first, [board], now)
  await shareProjectsWith(third, [board], now)
  await setCustomer(board, second)
  assert.deepEqual(await seenBy(first), [])
  assert.deepEqual(await seenBy(second), [board])
  assert.deepEqual(await seenBy(third), [board])
  await setCustomer(board, second)
  assert.deepEqual(await seenBy(second), [board], 'choosing the same customer changes nothing')
})

test('the project route ends the access before it writes the row', () => {
  const route = readFileSync(new URL('../server/api/projects/[id].ts', import.meta.url), 'utf8')
  const ends = route.indexOf('await endCustomerAccess(id, project.customerId, customerId)')
  assert.ok(ends > 0 && ends < route.indexOf('await db.update(projects)'))
})
