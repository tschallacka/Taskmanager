<script setup lang="ts">
import type { ProjectTask } from '~/composables/useProjects'
import { panelWidth } from '~/utils/panelWidth'
import { taskText } from '~/utils/taskTexts'

// What a click on a card shows in the very next frame: the panel's place, the title and the first of the text. Building the
// panel itself takes a few hundred milliseconds on a slow machine, and it takes this one's place when it is there.
const props = defineProps<{ task: ProjectTask }>()

const storedWidth = useCookie<number | null>('kanban-drawer-width', { default: () => null })
const width = panelWidth(storedWidth.value, window.innerWidth)
const text = computed(() => {
  const html = taskText(props.task.id)?.html
  if (!html) return props.task.card?.snippet ?? ''
  return new DOMParser().parseFromString(html.replace(/<(br|\/p|\/h[1-6]|\/li)\b[^>]*>/gi, '$&\n'), 'text/html').body.textContent?.trim().slice(0, 1500) ?? ''
})
</script>

<template>
  <div
    aria-hidden="true"
    class="fixed inset-0 z-50 bg-elevated/75"
    data-panel-preview
  >
    <div
      class="absolute inset-y-0 right-0 flex flex-col overflow-hidden bg-default ring ring-default"
      :style="{ width: `${width}px`, maxWidth: '100%' }"
    >
      <div class="h-20 shrink-0 border-b border-default" />
      <p class="shrink-0 px-5 pb-3 pt-4 text-lg font-semibold leading-snug text-default">
        {{ task.title }}
      </p>
      <div class="h-[21rem] shrink-0 border-b border-default" />
      <p class="whitespace-pre-line px-5 py-3 text-sm text-default">
        {{ text }}
      </p>
    </div>
  </div>
</template>
