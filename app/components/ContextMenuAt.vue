<script setup lang="ts">
import type { ContextMenuItem } from '@nuxt/ui'

// A right-click menu that is made on the first right-click, for what a page has many of: a card is one element instead of a
// menu of nine components around it. Mount it with the event that asked for it; call `open` for each one after that.
const props = defineProps<{
  items: ContextMenuItem[][]
  /** The right-click, or the long press of a finger or a pen. */
  at: MouseEvent
}>()

const anchor = useTemplateRef<HTMLElement>('anchor')

// The menu listens for a right-click on its own hidden element and opens where that one was.
function open(event: MouseEvent) {
  anchor.value?.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: false,
    cancelable: true,
    clientX: event.clientX,
    clientY: event.clientY
  }))
}
defineExpose({ open })

onMounted(() => open(props.at))
</script>

<template>
  <UContextMenu :items="items">
    <span
      ref="anchor"
      class="absolute size-0"
      aria-hidden="true"
    />
  </UContextMenu>
</template>
