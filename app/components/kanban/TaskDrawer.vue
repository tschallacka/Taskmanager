<script setup lang="ts">
import { columnDotAttrs } from '~/utils/tagColors'
import { format } from 'date-fns'
import { relativeTime } from '~/composables/useRelativeTime'
import type { Visibility, ProjectTask } from '~/composables/useProjects'
import { dueDayToMs, isOverdueDay } from '~/utils/dueDate'
import { absoluteUrl, copyTaskLink } from '~/utils/copyTaskLink'
import { activityStartsOpen, taskPanelPath } from '~/utils/taskPanelUrl'
import { panelTrail } from '~/utils/subtaskPanel'
import { taskLink } from '~/utils/taskLink'
import { taskText } from '~/utils/taskTexts'
import { PANEL_DEFAULT_WIDTH, PANEL_MIN_WIDTH, panelMaxWidth, panelWidth } from '~/utils/panelWidth'
import { shouldAdoptServerDescription, stripPendingPlaceholders } from '~/utils/editor/imagePlaceholders'

interface Task {
  id: string
  projectId?: string
  columnId: string
  title: string
  tags: string[]
  visibility?: Visibility
  assigneeId?: string | null
  dueOn?: string | null
  startOn?: string | null
  completedAt?: number | null
  createdAt: number
  updatedAt: number
}

const props = defineProps<{ task: Task | null }>()
const emit = defineEmits<{ close: [], shown: [] }>()

// The editor is the largest part of the panel's code (about 150 KB compressed), so the panel opens without it.
const RichEditor = shallowRef<typeof import('~/components/RichEditor.vue').default | null>(null)
import('~/components/RichEditor.vue').then((module) => {
  RichEditor.value = module.default
}).catch(() => {})
// The panel is drawn in three steps, so a click shows the task at once: the title, the properties and the description as
// text; then the other sections; then the editor, which takes longer to build than all the rest. Each step waits until the
// one before is on screen. Going from one task to another in an open panel keeps what is there.
const step = ref(1)
const belowWanted = computed(() => step.value > 1)
const editorWanted = computed(() => step.value > 2)
let stepTimer: ReturnType<typeof setTimeout> | null = null
function nextStep() {
  requestAnimationFrame(() => {
    stepTimer = setTimeout(() => {
      stepTimer = null
      if (!props.task) return
      step.value++
      if (step.value < 3) nextStep()
    }, 30)
  })
}
watch(() => props.task?.id, (id, previousId) => {
  if (previousId || !id) return
  if (stepTimer) clearTimeout(stepTimer)
  step.value = 1
  nextStep()
  // The first step is in the page now, and on screen with the next frame.
  nextTick(() => requestAnimationFrame(() => emit('shown')))
}, { immediate: true })
onBeforeUnmount(() => {
  if (stepTimer) clearTimeout(stepTimer)
})
// The board comes without the descriptions, so the task's own is read when it is opened (or a moment before, KanbanBoard.vue).
// What is kept from an earlier visit shows at once as text; the editor waits until the text is as new as the task, so
// nothing can be typed over a description this screen has not seen. Once it is, the editor stays.
const shownText = computed(() => taskText(shownTask.value?.id)?.html)
const textReady = ref(false)
const textFailed = ref(false)
const showsEditor = computed(() => Boolean(RichEditor.value && editorWanted.value && textReady.value))
async function readText() {
  const task = props.task
  if (!task) return
  textFailed.value = false
  try {
    // At once when the kept text is the latest.
    await loadTaskText(task.id)
    if (props.task?.id === task.id) textReady.value = true
  } catch {
    if (props.task?.id === task.id) textFailed.value = !textReady.value
  }
}
// The description as plain text, for the moment before the editor is there. Text only: nothing of it is put in the page as HTML.
const plainDescription = computed(() => {
  if (showsEditor.value) return ''
  const html = (shownText.value ?? '').replace(/<(br|\/p|\/h[1-6]|\/li|\/blockquote|\/pre)\b[^>]*>/gi, '$&\n')
  return new DOMParser().parseFromString(html, 'text/html').body.textContent?.trim() ?? ''
})

const toast = useToast()

// The task number is its id. The copy control puts a link to the task on the clipboard, as an html anchor with the
// number as its text, and the bare number as plain text (utils/copyTaskLink.ts).
const linkCopied = ref(false)
let copiedTimer: ReturnType<typeof setTimeout> | undefined
// On a phone, the Activity sheet is open (the comments and the composer fill the panel). A permalink (a comment in the
// address) opens it, so the comment and its window buttons are on screen.
const route = useRoute()
const activityOpen = ref(activityStartsOpen(route.params.comment))
watch(() => route.params.comment, (comment) => {
  if (activityStartsOpen(comment)) activityOpen.value = true
})
// The phone's tap chevron on an editable property row (the grid gets a third column for it). A read-only panel
// has no chevron: its rows show values only.
const chevronRow = `max-md:grid-cols-[6rem_1fr_1rem] max-md:after:content-['›'] max-md:after:text-lg max-md:after:leading-none max-md:after:text-dimmed`
async function copyTaskNumberLink() {
  const task = props.task
  if (!task) return
  const path = taskPanelPath(task.projectId ?? '', task.id)
  const href = absoluteUrl(window.location.origin, path)
  if (!(await copyTaskLink(href, task.id))) {
    toast.add({ title: 'The clipboard refused the link. Select the number and copy it.', icon: 'i-lucide-alert-triangle', color: 'warning' })
    return
  }
  // A second click restarts the two seconds, and an unmount clears the timer, so no timer writes after the panel is gone.
  clearTimeout(copiedTimer)
  linkCopied.value = true
  copiedTimer = setTimeout(() => (linkCopied.value = false), 2000)
}
const {
  activeProject,
  isCustomerView,
  boardColumns,
  boardTagCounts,
  people,
  personById,
  subtasksOf,
  updateTask,
  moveTask,
  deleteTask,
  restoreTask,
  loadComments,
  clearComments,
  loadTaskText,
  board,
  subtasks: subtaskRows
} = useProjects()

// A customer contact reads the task and talks about it; the task itself is the
// team's to edit, and the server refuses the rest.
const readonly = isCustomerView

function fullDate(ts: number) {
  return format(new Date(ts), 'PPp')
}

// The drawer reports "closed" once on mount, before any task is shown. Passing
// that on as a close would wipe a ?task= deep link before the board has even
// loaded the task it points at, so only a close of something open counts.
const open = computed({
  get: () => props.task !== null,
  set: (v: boolean) => { if (!v && props.task) emit('close') }
})

// The panel slides out over ~half a second. It renders the last task it was
// given rather than the prop, so closing it doesn't empty it mid-animation.
const shownTask = ref<Task | null>(props.task)
// Opened from the Inbox, the panel offers "Open on board": the card on its board, at the comment the notification is about.
const openOnBoardTo = computed(() => {
  const task = shownTask.value
  if (!task?.projectId || route.path !== '/projects/inbox') return null
  // The Inbox names the comment in its query (?comment=), so the link keeps it, as the path form does.
  return taskLink(task.projectId, task.id, linkedComment.value || null)
})
// A link to a comment (the path form, or ?comment= from the Inbox) opens the activity. On a phone the thread sits
// behind the Activity button, so without this the reply has no height and the jump lands on nothing.
const linkedComment = computed(() => {
  if (typeof route.params.comment === 'string') return route.params.comment
  return typeof route.query.comment === 'string' ? route.query.comment : ''
})
watch(linkedComment, (comment) => {
  if (comment) activityOpen.value = true
}, { immediate: true })

watch(() => props.task, (task) => {
  if (task) shownTask.value = task
})

const column = computed(() =>
  boardColumns.value.find(c => c.id === shownTask.value?.columnId) ?? null
)

// ─── Panel width: cookie-persisted, drag-resize, reset ──────

const DEFAULT_WIDTH = PANEL_DEFAULT_WIDTH
const MIN_WIDTH = PANEL_MIN_WIDTH

const storedWidth = useCookie<number | null>('kanban-drawer-width', { default: () => null })

const width = ref(DEFAULT_WIDTH)
const maxWidth = ref(DEFAULT_WIDTH)
// "Open as page" (the design's header button): the panel takes the whole content width. It is the same address, since the
// app has no task-only page; the width the person picked is kept for when they collapse it again.
const expanded = ref(false)

function measure() {
  maxWidth.value = panelMaxWidth(window.innerWidth)
  width.value = panelWidth(storedWidth.value, window.innerWidth)
}

onMounted(() => {
  measure()
  window.addEventListener('resize', measure)
})

onBeforeUnmount(() => {
  clearTimeout(copiedTimer)
  window.removeEventListener('resize', measure)
  window.removeEventListener('pointermove', onResizeMove)
  window.removeEventListener('pointerup', onResizeEnd)
})

let resizing = false

function onResizeStart(e: PointerEvent) {
  resizing = true
  e.preventDefault()
  window.addEventListener('pointermove', onResizeMove)
  window.addEventListener('pointerup', onResizeEnd)
}

function onResizeMove(e: PointerEvent) {
  if (!resizing) return
  width.value = Math.min(Math.max(window.innerWidth - e.clientX, MIN_WIDTH), maxWidth.value)
}

function onResizeEnd() {
  resizing = false
  window.removeEventListener('pointermove', onResizeMove)
  window.removeEventListener('pointerup', onResizeEnd)
  storedWidth.value = width.value === DEFAULT_WIDTH ? null : width.value
}

function resetWidth() {
  width.value = DEFAULT_WIDTH
  storedWidth.value = null
}

// Label box state, reset with the task.
const tagDraft = ref('')
const tagFocused = ref(false)
const tagHighlight = ref(-1)

// ─── Title (auto-save) ─────────────────────────────────────

const titleDraft = ref('')
let titleTimer: ReturnType<typeof setTimeout> | null = null
let titleDirty = false

// The id is passed in rather than read off props: by the time the task-switch
// watcher runs, props.task is already the task being opened, so flushing
// against it would write this task's draft onto the next one.
function flushTitle(taskId = props.task?.id) {
  if (titleTimer) {
    clearTimeout(titleTimer)
    titleTimer = null
  }
  if (!titleDirty) return
  titleDirty = false
  if (taskId) save({ title: titleDraft.value }, 'Could not rename the task', taskId)
}

// The store shows a change at once and puts it back when the server refuses it; this says so.
function save(patch: Parameters<typeof updateTask>[1], failure: string, taskId = props.task?.id) {
  if (!taskId) return
  updateTask(taskId, patch).catch(() => {
    toast.add({ title: failure, icon: 'i-lucide-alert-triangle', color: 'error' })
  })
}

watch(titleDraft, (v) => {
  if (!props.task || v === props.task.title) return
  titleDirty = true
  if (titleTimer) clearTimeout(titleTimer)
  titleTimer = setTimeout(() => flushTitle(), 600)
})

// ─── Description (auto-save) ────────────────────────────────

const editorContent = ref('')
let descTimer: ReturnType<typeof setTimeout> | null = null
let descDirty = false
let suppressSave = false
// What we have sent for this task. The server answers each save, and an answer can arrive after a newer edit: it is ours, not news.
const ownSaves: string[] = []

function flushDescription(taskId = props.task?.id) {
  if (descTimer) {
    clearTimeout(descTimer)
    descTimer = null
  }
  if (!descDirty) return
  descDirty = false
  // An image still uploading is not content yet: it is left out of what is saved, and comes in when it finishes.
  const html = stripPendingPlaceholders(editorContent.value)
  ownSaves.push(html)
  if (ownSaves.length > 20) ownSaves.shift()
  if (!taskId) return
  updateTask(taskId, { description: html }).catch(() => {
    // The text stays in the editor and goes out again with the next edit, or when the panel closes.
    if (props.task?.id === taskId) descDirty = true
    toast.add({ title: 'Could not save the description', description: 'Copy your text before you leave this page.', icon: 'i-lucide-alert-triangle', color: 'error' })
  })
}

watch(editorContent, () => {
  if (suppressSave) return
  descDirty = true
  if (descTimer) clearTimeout(descTimer)
  descTimer = setTimeout(() => flushDescription(), 600)
})

// Switching task saves whatever the previous one had pending — against that
// task's id — and then reloads every draft.
// Closing leaves every draft alone: the panel is still on screen animating out,
// and the next open overwrites them anyway.
watch(() => props.task?.id, (id, previousId) => {
  flushTitle(previousId)
  flushDescription(previousId)
  ownSaves.length = 0
  if (!id) return

  titleDraft.value = props.task?.title ?? ''
  suppressSave = true
  editorContent.value = taskText(id)?.html ?? ''
  nextTick(() => {
    suppressSave = false
  })
  textReady.value = false
  void readText()

  tagDraft.value = ''
  tagHighlight.value = -1
  clearComments()
  loadComments(id)
}, { immediate: true })

// Changes made elsewhere — an agent over MCP, a teammate, the AI chat — land in
// the open panel, but never on top of what the user is in the middle of typing.
watch(() => props.task?.title, (title) => {
  if (title === undefined || titleDirty || titleTimer) return
  if (title !== titleDraft.value) titleDraft.value = title
})

// The row changed, so its description may have.
watch(() => props.task?.updatedAt, (now, before) => {
  if (now && before) void readText()
})

watch(() => taskText(props.task?.id)?.html, (description) => {
  if (description === undefined || descDirty || descTimer) return
  // An answer to our own save, or a copy taken while an upload is pending, must not replace the editor (see shouldAdoptServerDescription).
  if (!shouldAdoptServerDescription(description, editorContent.value, ownSaves)) return
  suppressSave = true
  editorContent.value = description
  nextTick(() => {
    suppressSave = false
  })
})

onBeforeUnmount(() => {
  flushTitle()
  flushDescription()
})

// ─── Images ────────────────────────────────────────────────

// Pasted or dropped into the description. The file is stored with the task and
// served from the task's own attachment route.
// A failure rejects with the server's reason; the editor puts that reason in the visible line where the image was.
async function uploadImage(file: File, onProgress?: (progress: number | null) => void): Promise<string | null> {
  const id = props.task?.id
  if (!id) throw new Error('Save the task first, then paste the image.')
  const form = new FormData()
  form.append('file', file)
  // XMLHttpRequest, not $fetch: only it reports how much of the upload has gone out. Without a known length the bar is indeterminate.
  return new Promise<string>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `/api/tasks/${id}/attachments`)
    xhr.upload.onprogress = e => onProgress?.(e.lengthComputable ? e.loaded / e.total : null)
    xhr.onload = () => {
      let body: { url?: string, message?: string } = {}
      try {
        body = JSON.parse(xhr.responseText || '{}')
      } catch {
        body = {}
      }
      if (xhr.status >= 200 && xhr.status < 300 && body.url) resolve(body.url)
      else reject(new Error(body.message || xhr.statusText || 'The upload failed'))
    }
    xhr.onerror = () => reject(new Error('The upload failed: no connection'))
    onProgress?.(null)
    xhr.send(form)
  })
}

// ─── Labels ────────────────────────────────────────────────

// A label is only worth anything when it is the same label the rest of the board
// carries, and typing one from memory is how a board ends up holding "bug",
// "bugs" and "Bug" in three different colours. Focusing the field offers what is
// already in use; typing narrows it.
const tagSuggestions = computed(() => {
  const partial = tagDraft.value.trim().toLowerCase()
  const own = props.task?.tags ?? []
  return boardTagCounts.value
    .map(([tag]) => tag)
    .filter(tag => !own.includes(tag) && (!partial || tag.includes(partial)))
    .slice(0, 6)
})

const showTagSuggestions = computed(() => tagFocused.value && tagSuggestions.value.length > 0)

// -1 is "nothing picked": an open list under an empty field is a menu to look
// at, not an answer waiting on Enter. Typing narrows it to a best match, and
// arrowing always picks.
watch(tagDraft, (draft) => {
  tagHighlight.value = draft.trim() ? 0 : -1
})

function addTagValue(value: string) {
  const tag = value.trim().toLowerCase()
  tagDraft.value = ''
  tagHighlight.value = -1
  if (!tag || !props.task || props.task.tags.includes(tag)) return
  save({ tags: [...props.task.tags, tag] }, 'Could not add the label')
}

function addTag() {
  addTagValue(tagDraft.value)
}

function removeTag(tag: string) {
  if (!props.task) return
  save({ tags: props.task.tags.filter(t => t !== tag) }, 'Could not remove the label')
}

function onTagKeydown(e: KeyboardEvent) {
  const suggestions = showTagSuggestions.value ? tagSuggestions.value : []

  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!suggestions.length) return
    e.preventDefault()
    const step = e.key === 'ArrowDown' ? 1 : -1
    tagHighlight.value = (Math.max(tagHighlight.value, 0) + step + suggestions.length) % suggestions.length
  } else if (e.key === 'Enter' || e.key === ',') {
    e.preventDefault()
    // The picked suggestion is what the field is offering, so that is what Enter
    // takes; with nothing picked it is the label being typed.
    addTagValue(suggestions[tagHighlight.value] ?? tagDraft.value)
  } else if (e.key === 'Escape') {
    if (!suggestions.length) return
    e.preventDefault()
    e.stopPropagation()
    tagFocused.value = false
  } else if (e.key === 'Backspace' && !tagDraft.value && props.task?.tags.length) {
    removeTag(props.task.tags[props.task.tags.length - 1]!)
  }
}

function onTagBlur() {
  tagFocused.value = false
  addTag()
}

// ─── Comments ──────────────────────────────────────────────

// The thread and its box live in TaskComments.vue. Escape goes to the thread
// first, so it can end a reply or an edit before the drawer closes.
const thread = ref<{ handleEscape: () => boolean } | null>(null)

function onDrawerEscape(event: KeyboardEvent) {
  if (thread.value?.handleEscape()) event.preventDefault()
}

// ─── Done, assignee, due date ──────────────────────────────

const taskCompleted = computed(() => shownTask.value?.completedAt != null)

async function patchTask(patch: Parameters<typeof updateTask>[1], failure: string) {
  const task = props.task
  if (!task || readonly.value) return
  try {
    await updateTask(task.id, patch)
  } catch {
    toast.add({ title: failure, icon: 'i-lucide-alert-triangle', color: 'error' })
  }
}

function toggleCompleted() {
  return patchTask({ completed: !taskCompleted.value }, 'Could not update the task')
}

const assignee = computed(() => personById(shownTask.value?.assigneeId))

const assigneeItems = computed(() => [
  [{ label: 'Unassigned', icon: 'i-lucide-user-x', onSelect: () => patchTask({ assigneeId: null }, 'Could not change the assignee') }],
  people.value.map(person => ({
    // Customer contacts are told apart, since giving them work is a choice.
    label: person.kind === 'customer' ? `${person.name || person.email || ''} (customer)` : person.name || person.email || '',
    avatar: { src: person.image ?? undefined, alt: person.name || person.email || '' },
    onSelect: () => patchTask({ assigneeId: person.id }, 'Could not change the assignee')
  }))
])

function onDueChange(event: Event) {
  const value = (event.target as HTMLInputElement).value
  patchTask({ dueOn: value || null }, 'Could not change the due date')
}

function onStartChange(event: Event) {
  const value = (event.target as HTMLInputElement).value
  patchTask({ startOn: value || null }, 'Could not change the start date')
}

const dueOverdue = computed(() => {
  const due = shownTask.value?.dueOn
  return !!due && !taskCompleted.value && isOverdueDay(due)
})

// ─── Subtasks ──────────────────────────────────────────────

// Every subtask under the task, at any nesting depth — the checklist header
// counts the whole tree, matching the card badge (see KanbanCard.vue).
function allSubtasks(taskId: string): ProjectTask[] {
  const direct = subtasksOf(taskId)
  return direct.flatMap(t => [t, ...allSubtasks(t.id)])
}
const subtasks = computed(() => shownTask.value ? allSubtasks(shownTask.value.id) : [])
// The path from the top card to this task (Parent > Subtask), each link opening that task's panel (subtaskPanel.ts).
const trail = computed(() => (shownTask.value && board.value ? panelTrail(shownTask.value, board.value.tasks, subtaskRows.value) : []))

// ─── Visibility ────────────────────────────────────────────

const taskInternal = computed(() => shownTask.value?.visibility === 'internal')

// The labelled choices of the visibility select (the state row, redesign card 5/9).
const visibilityItems = [
  { label: 'Team only', value: 'internal', icon: 'i-lucide-lock' },
  { label: 'Shared with customer', value: 'customer', icon: 'i-lucide-eye' }
]

async function setTaskVisibility(next: Visibility) {
  const task = props.task
  if (!task || readonly.value) return
  const before = task.visibility
  if (before === next) return
  // The Undo toast is the safety net, so a change does not ask first.
  try {
    await updateTask(task.id, { visibility: next })
  } catch {
    toast.add({ title: 'Could not change who sees this task', icon: 'i-lucide-alert-triangle', color: 'error' })
    return
  }
  // The undo puts the task back the way it was; it does not ask again.
  toast.add({
    title: next === 'internal' ? 'Now team only: the customer cannot see this task.' : 'Now shared with the customer.',
    duration: 6000,
    actions: [{
      label: 'Undo',
      onClick: () => {
        void updateTask(task.id, { visibility: before }).catch(() => {
          toast.add({ title: 'Could not undo', icon: 'i-lucide-alert-triangle', color: 'error' })
        })
      }
    }]
  })
}

// ─── Move / delete ─────────────────────────────────────────

async function moveToColumn(columnId: string) {
  if (!props.task || props.task.columnId === columnId) return
  try {
    await moveTask(props.task.id, columnId, null, null)
  } catch {
    toast.add({ title: 'Could not move the task', icon: 'i-lucide-alert-triangle', color: 'error' })
  }
}

const stateItems = computed(() =>
  [boardColumns.value.map(c => ({
    label: c.name,
    // Rendered by the #item slot below: the same dot as the board column, so
    // state reads the same in both places.
    dot: columnDotAttrs(c),
    active: c.id === props.task?.columnId,
    onSelect: () => moveToColumn(c.id)
  }))]
)

const deleteOpen = ref(false)

function confirmDelete() {
  if (!props.task) return
  deleteOpen.value = false
  const id = props.task.id
  // Drop pending autosaves: the row is about to be gone.
  descDirty = false
  titleDirty = false
  emit('close')
  deleteTask(id).catch(() => {
    toast.add({ title: 'Could not move the task to the trash', icon: 'i-lucide-alert-triangle', color: 'error' })
  })
  toast.add({
    title: 'Task moved to Trash',
    icon: 'i-lucide-trash-2',
    duration: 10000,
    actions: [{
      label: 'Undo',
      onClick: () => {
        void restoreTask(id).catch(() => {
          toast.add({ title: 'Could not undo', icon: 'i-lucide-alert-triangle', color: 'error' })
        })
      }
    }]
  })
}

const menuItems = computed(() => [[
  { label: 'Copy link', icon: 'i-lucide-link', onSelect: copyTaskNumberLink },
  { label: 'Reset panel width', icon: 'i-lucide-rotate-ccw', onSelect: resetWidth }
], ...(readonly.value
  ? []
  : [[{
      label: 'Delete task',
      icon: 'i-lucide-trash-2',
      color: 'error' as const,
      onSelect: () => { deleteOpen.value = true }
    }]])])
</script>

<template>
  <!-- `handle-only` with no handle rendered means nothing on the panel is a
       drag surface: swipe-to-dismiss fired on mouse drags inside the
       description and comment fields. Close is the X, a click outside, or
       Escape. The left edge still resizes. -->
  <UDrawer
    v-model:open="open"
    direction="right"
    :handle="false"
    handle-only
    :ui="{ overlay: '[animation:none]!', content: 'inset-y-0 right-0 rounded-none [animation:none]!' }"
    :content="{ onEscapeKeyDown: onDrawerEscape }"
  >
    <template #content>
      <div
        v-if="shownTask"
        class="relative flex h-full flex-col bg-default focus:outline-none"
        :style="{ width: expanded ? '100%' : `${width}px`, maxWidth: '100%' }"
      >
        <!-- Resize edge -->
        <div
          class="group absolute inset-y-0 left-0 z-20 w-1.5 cursor-col-resize"
          @pointerdown="onResizeStart"
        >
          <div class="absolute inset-y-0 left-0 w-px bg-default transition-colors group-hover:bg-primary" />
        </div>

        <!-- Header: state, breadcrumb, actions -->
        <header class="flex flex-wrap shrink-0 items-center gap-x-2 gap-y-1.5 border-b border-default px-4 py-2.5">
          <!-- The trail for a subtask: Parent > Subtask. Each parent opens its own panel; the subtask is the current page. -->
          <nav
            v-if="trail.length > 1"
            aria-label="Task path"
            class="flex min-w-0 basis-full flex-wrap items-center gap-1 text-xs text-muted"
          >
            <template
              v-for="(node, i) in trail"
              :key="node.id"
            >
              <span
                v-if="i > 0"
                aria-hidden="true"
              >›</span>
              <NuxtLink
                v-if="i < trail.length - 1"
                :to="taskPanelPath(activeProject?.id ?? '', node.id)"
                class="truncate hover:text-default"
              >{{ node.title }}</NuxtLink>
              <span
                v-else
                aria-current="page"
                class="truncate text-default"
              >{{ node.title }}</span>
            </template>
          </nav>
          <!-- The button borrows the menu's own padding and gap (6px each) so
               that with the menu flush against it, its dot and label sit on the
               same two vertical lines as every dot and label in the list.
               `items-center` because the theme starts menu items at the top,
               which leaves the dots riding above their labels. -->
          <UButton
            v-if="!readonly"
            :icon="taskCompleted ? 'i-lucide-circle-check' : 'i-lucide-circle'"
            size="xs"
            :color="taskCompleted ? 'success' : 'neutral'"
            :variant="taskCompleted ? 'soft' : 'outline'"
            :label="taskCompleted ? 'Done' : 'Mark done'"
            class="shrink-0"
            @click="toggleCompleted"
          />
          <UBadge
            v-else-if="taskCompleted"
            color="success"
            variant="soft"
            icon="i-lucide-circle-check"
            class="shrink-0"
          >
            Done
          </UBadge>
          <UBadge
            v-if="readonly"
            color="neutral"
            variant="soft"
            class="shrink-0 gap-1.5"
          >
            <span
              class="size-2 shrink-0 rounded-full"
              :class="columnDotAttrs(column ?? { name: '' }).class"
              :style="columnDotAttrs(column ?? { name: '' }).style"
            />
            {{ column?.name ?? 'No column' }}
          </UBadge>
          <UDropdownMenu
            v-else
            :items="stateItems"
            :content="{ align: 'start', collisionPadding: 12 }"
            :ui="{ item: 'items-center' }"
          >
            <UButton
              color="neutral"
              variant="soft"
              size="xs"
              trailing-icon="i-lucide-chevron-down"
              :ui="{ base: 'px-1.5 gap-1.5' }"
            >
              <span
                class="size-2 shrink-0 rounded-full"
                :class="columnDotAttrs(column ?? { name: '' }).class"
                :style="columnDotAttrs(column ?? { name: '' }).style"
              />
              {{ column?.name ?? 'No column' }}
            </UButton>

            <template #item="{ item }">
              <span
                class="size-2 shrink-0 rounded-full"
                :class="item.dot.class"
                :style="item.dot.style"
              />
              <span class="flex-1 truncate text-left">{{ item.label }}</span>
              <UIcon
                v-if="item.active"
                name="i-lucide-check"
                class="size-3.5 text-primary"
              />
            </template>
          </UDropdownMenu>

          <!-- The number and the edit time are a second row under the controls: beside them there was no room, and Close fell to
               a row of its own. This empty span is the row break. -->
          <span
            aria-hidden="true"
            class="order-last basis-full"
          />
          <!-- The task number, with a copy control: the link to the task goes on the clipboard, as a number that is a link
               in a rich editor. One compact element, so it fits a phone-width panel. -->
          <span
            class="order-last inline-flex min-w-0 max-w-[11rem] shrink-0 items-center gap-0.5 font-mono text-xs text-muted"
            data-testid="task-number"
          >
            <span
              class="truncate"
              :title="shownTask.id"
            >{{ shownTask.id }}</span>
            <UButton
              :icon="linkCopied ? 'i-lucide-check' : 'i-lucide-link'"
              size="xs"
              color="neutral"
              variant="ghost"
              aria-label="Copy task link"
              :title="linkCopied ? 'Copied' : 'Copy task link'"
              class="shrink-0"
              @click="copyTaskNumberLink"
            />
            <span
              v-if="linkCopied"
              role="status"
              class="shrink-0 text-xs text-success"
            >Copied</span>
          </span>

          <!-- Board and last-edited time, kept to one quiet line; the exact
               timestamps live in the tooltip. -->
          <span
            class="order-last min-w-0 flex-1 truncate text-xs text-dimmed"
            :title="`Created ${fullDate(shownTask.createdAt)}\nUpdated ${fullDate(shownTask.updatedAt)}`"
          >
            <template v-if="activeProject">{{ activeProject.name }} · </template>edited {{ relativeTime(shownTask.updatedAt) }}
          </span>

          <!-- Who sees the task: a labelled select. The change is applied at once, with the 6 s Undo toast. -->
          <USelect
            v-if="!readonly"
            :model-value="taskInternal ? 'internal' : 'customer'"
            :items="visibilityItems"
            value-key="value"
            size="xs"
            aria-label="Who sees this task"
            class="w-44 shrink-0 max-md:order-last max-md:w-full md:ml-auto"
            :ui="{ content: 'z-[80] min-w-fit max-w-[calc(100vw-2rem)]' }"
            @update:model-value="(v: string) => setTaskVisibility(v as Visibility)"
          />

          <UButton
            :icon="expanded ? 'i-lucide-minimize-2' : 'i-lucide-maximize-2'"
            size="xs"
            color="neutral"
            variant="ghost"
            aria-label="Open as page"
            :title="expanded ? 'Back to panel width' : 'Open as page'"
            :aria-pressed="expanded ? 'true' : 'false'"
            class="shrink-0"
            :class="readonly ? 'ml-auto' : 'max-md:ml-auto'"
            @click="expanded = !expanded"
          />

          <UDropdownMenu
            :items="menuItems"
            :content="{ align: 'end', collisionPadding: 12 }"
          >
            <UButton
              icon="i-lucide-ellipsis"
              size="xs"
              color="neutral"
              variant="ghost"
              aria-label="Task options"
            />
          </UDropdownMenu>
          <!-- On a phone the card is full screen: a back arrow returns to the Inbox list (closing the panel). -->
          <UButton
            v-if="openOnBoardTo"
            icon="i-lucide-arrow-left"
            size="xs"
            color="neutral"
            variant="ghost"
            aria-label="Back to the inbox"
            class="md:hidden"
            data-inbox-back
            @click="emit('close')"
          />
          <UButton
            v-if="openOnBoardTo"
            class="max-md:hidden"
            label="Open on board"
            icon="i-lucide-external-link"
            size="xs"
            color="neutral"
            variant="ghost"
            :to="openOnBoardTo"
            data-open-on-board
          />
          <UButton
            icon="i-lucide-x"
            size="xs"
            color="neutral"
            variant="ghost"
            aria-label="Close"
            @click="emit('close')"
          />
        </header>

        <!-- Title + labels + description -->
        <!-- Everything below the header scrolls as one on a short screen (a phone), with
             the description kept at a usable height instead of squeezed to its toolbar. -->
        <div
          data-drawer-body
          class="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain"
        >
          <div class="shrink-0 px-5 pb-3 pt-4">
            <UTextarea
              v-model="titleDraft"
              :rows="1"
              autoresize
              variant="none"
              placeholder="Task title"
              :readonly="readonly"
              class="w-full"
              :ui="{ base: 'px-0 py-0 text-lg font-semibold leading-snug resize-none' }"
              @keydown.enter.prevent="($event.target as HTMLTextAreaElement).blur()"
            />
          </div>

          <!-- Properties, two columns on a wide panel and rows on a phone, in this order: Assignee, Due date,
               Start date, Labels, the custom fields (Priority). Time, Blocked by and GitHub are full-width blocks
               below them (redesign card 5/9). -->
          <dl class="grid shrink-0 grid-cols-1 gap-x-6 gap-y-1.5 px-5 pb-3 text-xs md:grid-cols-2 [&>div]:max-md:min-h-11">
            <div
              class="grid grid-cols-[6rem_1fr] items-center gap-x-3"
              :class="readonly ? '' : chevronRow"
            >
              <dt class="text-muted">
                Assignee
              </dt>
              <dd class="min-w-0">
                <UDropdownMenu
                  v-if="!readonly"
                  :items="assigneeItems"
                  :content="{ align: 'start', collisionPadding: 12 }"
                >
                  <UButton
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    class="-ml-2 max-w-full"
                    :avatar="assignee ? { src: assignee.image ?? undefined, alt: assignee.name || assignee.email || '' } : undefined"
                    :icon="assignee ? undefined : 'i-lucide-user-plus'"
                    :label="assignee ? (assignee.name || assignee.email || '') : 'No assignee'"
                    :ui="{ label: assignee ? 'text-default' : 'text-dimmed' }"
                  />
                </UDropdownMenu>
                <span
                  v-else
                  class="text-default"
                >{{ assignee ? (assignee.name || assignee.email) : 'No assignee' }}</span>
              </dd>
            </div>

            <div
              class="grid grid-cols-[6rem_1fr] items-center gap-x-3"
              :class="readonly ? '' : chevronRow"
            >
              <dt class="text-muted">
                Due date
              </dt>
              <dd class="flex min-w-0 items-center gap-1">
                <input
                  v-if="!readonly"
                  type="date"
                  min="2000-01-01"
                  max="2999-12-31"
                  :value="shownTask.dueOn ?? ''"
                  class="rounded bg-transparent px-0 py-0.5 text-xs outline-none focus:ring-1 focus:ring-primary"
                  :class="dueOverdue ? 'font-medium text-error' : shownTask.dueOn ? 'text-default' : 'text-dimmed'"
                  @change="onDueChange"
                >
                <span
                  v-else
                  :class="dueOverdue ? 'font-medium text-error' : 'text-default'"
                >{{ shownTask.dueOn ? format(new Date(dueDayToMs(shownTask.dueOn)), 'PP') : 'No due date' }}</span>
                <UButton
                  v-if="!readonly && shownTask.dueOn"
                  icon="i-lucide-x"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  aria-label="Clear due date"
                  @click="patchTask({ dueOn: null }, 'Could not change the due date')"
                />
              </dd>
            </div>

            <div
              class="grid grid-cols-[6rem_1fr] items-center gap-x-3"
              :class="readonly ? '' : chevronRow"
            >
              <dt class="text-muted">
                Start date
              </dt>
              <dd class="flex min-w-0 items-center gap-1">
                <input
                  v-if="!readonly"
                  type="date"
                  min="2000-01-01"
                  max="2999-12-31"
                  :value="shownTask.startOn ?? ''"
                  class="rounded bg-transparent px-0 py-0.5 text-xs outline-none focus:ring-1 focus:ring-primary"
                  :class="shownTask.startOn ? 'text-default' : 'text-dimmed'"
                  data-start-input
                  @change="onStartChange"
                >
                <span
                  v-else
                  class="text-default"
                >{{ shownTask.startOn ? format(new Date(dueDayToMs(shownTask.startOn)), 'PP') : 'No start date' }}</span>
                <UButton
                  v-if="!readonly && shownTask.startOn"
                  icon="i-lucide-x"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  aria-label="Clear start date"
                  @click="patchTask({ startOn: null }, 'Could not change the start date')"
                />
              </dd>
            </div>

            <div
              class="grid grid-cols-[6rem_1fr] items-start gap-x-3"
              :class="readonly ? '' : chevronRow"
            >
              <dt class="pt-0.5 text-muted">
                Labels
              </dt>
              <dd class="min-w-0">
                <div class="flex flex-wrap items-center gap-1.5">
                  <KanbanLabelChip
                    v-for="tag in shownTask.tags"
                    :key="tag"
                    :tag="tag"
                    :editable="!readonly"
                    :removable="!readonly"
                    chip-class="text-xs"
                    @remove="removeTag"
                  />
                  <div
                    v-if="!readonly"
                    class="relative min-w-24 flex-1"
                  >
                    <input
                      v-model="tagDraft"
                      :placeholder="shownTask.tags.length ? 'Add label…' : 'Add a label…'"
                      class="w-full bg-transparent py-0.5 text-xs text-default outline-none placeholder:text-dimmed"
                      @keydown="onTagKeydown"
                      @focus="tagFocused = true"
                      @input="tagFocused = true"
                      @blur="onTagBlur"
                    >

                    <!-- The board's own labels. `mousedown.prevent` keeps the field
                         focused so picking one is not read as blurring away from it. -->
                    <div
                      v-if="showTagSuggestions"
                      class="absolute left-0 top-full z-20 mt-1 w-44 rounded-lg border border-default bg-default p-1 shadow-lg"
                    >
                      <button
                        v-for="(tag, index) in tagSuggestions"
                        :key="tag"
                        class="flex w-full items-center rounded-md px-1 py-1 text-left transition-colors"
                        :class="index === tagHighlight ? 'bg-elevated' : 'hover:bg-elevated/60'"
                        @mousedown.prevent="addTagValue(tag)"
                      >
                        <KanbanLabelChip
                          :tag="tag"
                          chip-class="min-w-0 text-xs"
                        />
                      </button>
                    </div>
                  </div>
                </div>
              </dd>
            </div>

            <KanbanTaskFields
              v-if="!readonly && shownTask"
              :task-id="shownTask.id"
            />
          </dl>

          <template v-if="belowWanted">
            <KanbanTaskTime
              v-if="!readonly && shownTask"
              :task-id="shownTask.id"
            />

            <KanbanTaskBlockers
              v-if="shownTask"
              :task-id="shownTask.id"
              :readonly="readonly"
            />

            <KanbanTaskGithub
              v-if="shownTask"
              :task-id="shownTask.id"
              :readonly="readonly"
            />
          </template>
          <!-- Their room is kept for the moment before they are there, so the description does not jump down. -->
          <div
            v-else-if="!readonly"
            aria-hidden="true"
            class="min-h-[17.8rem] shrink-0 border-t border-default"
          />

          <!-- Description (before the subtasks, redesign card 5/9): the rich-text editor, bounded so it keeps its own scroll -->
          <div class="flex min-h-72 flex-col border-t border-default">
            <div
              v-if="textFailed"
              class="flex items-center gap-3 px-5 py-3 text-sm text-muted"
              role="alert"
              data-description-failed
            >
              The description could not be loaded.
              <UButton
                label="Try again"
                size="xs"
                color="neutral"
                variant="soft"
                @click="readText"
              />
            </div>
            <div
              v-else-if="readonly"
              class="min-h-0 flex-1 overflow-y-auto"
            >
              <LazyReadOnlyRichText :content="shownText ?? ''" />
            </div>
            <!-- The text shows at once; the editor takes its place when its code has arrived and the text is the latest. -->
            <p
              v-else-if="!showsEditor"
              class="min-h-0 flex-1 overflow-y-auto whitespace-pre-line px-5 py-3 text-sm"
              :class="shownText === undefined ? 'text-dimmed' : 'text-default'"
              data-description-text
            >
              {{ shownText === undefined ? 'Loading…' : plainDescription }}
            </p>
            <RichEditor
              v-else
              v-model="editorContent"
              :upload-image="uploadImage"
              toolbar-on-focus
              placeholder="Add a description… (@ for dates, / for commands)"
              class="min-h-0 flex-1"
            />
          </div>

          <!-- Subtasks: an Asana-style checklist, nestable and drag-reorderable. -->
          <div
            v-if="belowWanted && (subtasks.length || !readonly)"
            class="shrink-0 border-t border-default px-5 py-2.5"
          >
            <p class="mb-1 text-xs font-medium text-muted">
              Subtasks
              <span
                v-if="subtasks.length"
                class="tabular-nums text-dimmed"
              >{{ subtasks.filter(s => s.completedAt != null).length }}/{{ subtasks.length }}</span>
            </p>
            <KanbanSubtaskList
              v-if="shownTask"
              :parent-task-id="shownTask.id"
              :readonly="readonly"
            />
          </div>

          <!-- Activity: inline on a wide panel. On a phone it is a sheet opened from its bar, so the
               description and the composer do not compete for one screen (redesign card 5/9, page 11). -->
          <div :class="activityOpen ? 'max-md:fixed max-md:inset-0 max-md:z-30 max-md:flex max-md:flex-col max-md:bg-default' : ''">
            <button
              type="button"
              class="flex w-full items-center justify-between border-t border-default px-5 py-2.5 text-left text-xs font-medium text-muted md:hidden"
              :aria-expanded="activityOpen ? 'true' : 'false'"
              data-activity-toggle
              @click="activityOpen = !activityOpen"
            >
              {{ activityOpen ? 'Close activity' : 'Activity' }}
              <UIcon
                :name="activityOpen ? 'i-lucide-chevron-down' : 'i-lucide-chevron-up'"
                class="size-4"
              />
            </button>
            <KanbanTaskComments
              v-if="shownTask && belowWanted"
              :key="shownTask.id"
              ref="thread"
              :class="activityOpen ? 'max-md:min-h-0 max-md:flex-1' : 'max-md:hidden'"
              :task-id="shownTask.id"
              :readonly="readonly"
            />
          </div>
        </div>
      </div>
    </template>
  </UDrawer>

  <UModal
    v-model:open="deleteOpen"
    title="Delete task?"
    description="It moves to the board's trash with its updates. Project options > Show trashed can restore it for the next 7 days."
    :ui="{ footer: 'justify-end' }"
  >
    <template #footer>
      <UButton
        label="Cancel"
        color="neutral"
        variant="ghost"
        @click="deleteOpen = false"
      />
      <UButton
        label="Delete task"
        color="error"
        @click="confirmDelete"
      />
    </template>
  </UModal>
</template>
