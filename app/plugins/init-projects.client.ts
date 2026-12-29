import MiniSearch from 'minisearch'
import { initProjectsStore, takeProjects, trackInitialProjects } from '~/composables/useProjects'
import { loadInitialProjects } from '~/utils/projectsInitialLoad'
import { keptThenFresh, rememberSignedIn } from '~/utils/earlyFetch'
import { pruneKept } from '~/utils/kept'
import type { Project } from '~/composables/useProjects'
import { readSession } from '~/composables/useAuth'

type BoardSearchDoc = { id: string, type: 'project' | 'task', name: string, title: string, descriptionText: string }

// Loads the project list. The app does not wait for it: the pages show their loading state until `ready`, and a board opened
// by a direct link asks for its own data at the same time (loadBoard waits for this list where it needs it).
export default defineNuxtPlugin(() => {
  trackInitialProjects(start().catch(() => {}))
})

async function start() {
  const { data: session } = await readSession()
  rememberSignedIn(Boolean(session))
  if (!session) return

  // A tab coming back to the front reads the open board again, so a blocker finished in another tab shows
  // here. A return can fire visibilitychange alone, so that is the only trigger; the guard keeps one reload per return.
  const { activeProjectId, reloadBoardQuiet } = useProjects()
  // Never removed: the listener lives as long as the app, and this plugin runs once for it.
  let lastReturn = 0
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return
    const now = Date.now()
    if (now - lastReturn < 1000) return
    lastReturn = now
    if (activeProjectId.value) reloadBoardQuiet(activeProjectId.value)
  })

  // What this device keeps stays small: the boards and descriptions opened last, for a month.
  onNuxtReady(() => pruneKept([['/api/projects/', 12], ['/api/tasks/', 100]], 30 * 24 * 60 * 60 * 1000))

  const boardSearch = new MiniSearch<BoardSearchDoc>({
    idField: 'id',
    fields: ['name', 'title', 'descriptionText'],
    storeFields: ['id'],
    searchOptions: {
      boost: { title: 2, name: 2 },
      prefix: true,
      fuzzy: 0.2
    }
  })

  // A failed first read is retried once, and the store is initialised only with the full answer, so the search index is set. If the
  // retry fails too, the store stays not ready and the page keeps its loading line (not "No projects yet"). The task list is loaded
  // on first use (ensureTasks), not here.
  await loadInitialProjects(
    // The list of the last visit starts the app; the server's takes its place when it arrives.
    () => keptThenFresh('/api/projects', () => $fetch<Project[]>('/api/projects'), takeProjects),
    projects => initProjectsStore(projects, boardSearch)
  )
}
