// Stops a release that makes the app heavier to open. Run after a build: node scripts/speed-budget.mjs
//
// It weighs what a browser has to download and run for a page, in compressed kilobytes. Times differ from one machine to the
// next and would fail at random; weight does not. The other limits are ordinary tests: a change draws before the server
// answers and reads nothing whole (tests/instant-actions.test.ts), and a board is sent without its descriptions
// (tests/small-board-db.test.ts).
//
// A limit is there to be noticed, not to be raised in passing: raise one only together with the reason, in the same change.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

// The build joins and renames files, so a part of the app is found by a marker that only its own template has.
const APP = 'app-main'
const BOARD = 'data-board-search|data-done-drop-slot'
const PANEL = 'data-drawer-body'
const LIMITS = [
  { what: 'a page of the app', markers: APP, kb: 330 },
  { what: 'a board, with the app', markers: `${APP}|${BOARD}`, kb: 460 },
  { what: 'the task panel, on top of a board', markers: PANEL, on: `${APP}|${BOARD}`, kb: 90 },
  { what: 'the styles', styles: true, kb: 45 }
]

const folder = join(process.cwd(), '.output/public/_nuxt')
const names = readdirSync(folder)
const sources = new Map(names.filter(name => name.endsWith('.js')).map(name => [name, readFileSync(join(folder, name), 'utf8')]))
const weigh = name => gzipSync(readFileSync(join(folder, name))).length / 1024
const total = files => [...files].reduce((sum, name) => sum + weigh(name), 0)

/** The files with a marker, and every file those import at once. What is loaded later, with import(), does not count. */
function needed(markers) {
  const seen = new Set()
  const visit = (name) => {
    if (seen.has(name) || !sources.has(name)) return
    seen.add(name)
    for (const [, next] of sources.get(name).matchAll(/(?:\bfrom|\bimport)\s*["']\.\/([\w-]+\.js)["']/g)) visit(next)
  }
  for (const marker of markers.split('|')) {
    const found = [...sources].filter(([, text]) => text.includes(marker)).map(([name]) => name)
    if (!found.length) throw new Error(`No built file has ${marker}: this check has to follow the change to that template.`)
    found.forEach(visit)
  }
  return seen
}

let over = false
for (const { what, markers, on, styles, kb } of LIMITS) {
  const under = on ? needed(on) : new Set()
  const files = styles ? names.filter(name => /^entry\..+\.css$/.test(name)) : [...needed(markers)].filter(name => !under.has(name))
  const weight = total(files)
  const bad = weight > kb
  over ||= bad
  console.log(`${bad ? 'OVER ' : 'ok   '} ${what}: ${weight.toFixed(0)} KB of ${kb} KB, in ${files.length} files`)
}

if (over) {
  console.error('\nThe app got heavier to open than it may be. Load the new part only where it is used (a Lazy component, or import() on the\nfirst use), or raise the limit in scripts/speed-budget.mjs with the reason.')
  process.exit(1)
}
