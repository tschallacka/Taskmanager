// Speed, the app's own start: what a board has many of is one element, and a menu or a dialog is made when it is first opened.
// A board of 58 cards made 2,976 components before its first card was on screen; now it makes some 770. Source checks: the
// behaviour of the menus is Nuxt UI's own, which these only put off.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

test('a card has no menu around it until the first right-click', () => {
  const card = read('app/components/kanban/KanbanCard.vue')
  assert.doesNotMatch(card, /<UContextMenu/)
  assert.match(card, /<ContextMenuAt\s+v-if="menuAt"/)
  assert.doesNotMatch(card, /addEventListener/, 'no listener for each card either')
})

test('the first screen of a board makes no menu or dialog that nobody asked for', () => {
  const files = ['kanban/KanbanBoard', 'AppSidebar', 'ProjectsListPanel', 'TeamSwitcher', 'TeamJoinCreateModals', 'CustomersModal', 'AdminUsersModal', 'ManagementTokenDialog', 'PhoneCardSheet', 'BoardShare', 'kanban/ListRowMeta', 'kanban/SubtaskList']
  for (const name of files) assert.doesNotMatch(read(`app/components/${name}.vue`), /<UDropdownMenu|<UModal/, `${name} uses OnDemandMenu and OnDemandModal`)
  assert.doesNotMatch(read('app/pages/projects/[id].vue'), /<UDropdownMenu/)
})

test('a closed menu says what it is, and opens with the same keys and click as the menu itself', () => {
  const menu = read('app/components/OnDemandMenu.vue')
  assert.match(menu, /'aria-haspopup': 'menu'/)
  assert.match(menu, /'aria-expanded': 'false'/)
  assert.match(menu, /\['Enter', ' ', 'ArrowDown'\]/)
  assert.match(menu, /event\.button !== 0 \|\| event\.ctrlKey/)
})

test('every icon is one element, also those inside Nuxt UI', () => {
  assert.match(read('nuxt.config.ts'), /name: 'light-icon'[\s\S]*?app\/overrides\/Icon\.ts/)
  assert.match(read('app/overrides/Icon.ts'), /return h\('svg', \{/)
})

test('the board page measures its tabs after the browser has laid the page out, not while it starts', () => {
  const page = read('app/pages/projects/[id].vue')
  assert.match(page, /new ResizeObserver\(updateTabCues\)/)
  assert.doesNotMatch(page, /nextTick\(updateTabCues\)/)
})

test('the frame of the app is fetched beside the page, not after it', () => {
  const plugin = read('app/plugins/early-layout.client.ts')
  assert.match(plugin, /import\('~\/layouts\/app\.vue'\)/)
  assert.match(plugin, /order: -30,/, 'before the router (-20), which holds the later plugins until the page\'s code is there')
})
