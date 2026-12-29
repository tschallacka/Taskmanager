<script setup lang="ts">
import { cloneVNode, Comment, type FunctionalComponent } from 'vue'

// A UDropdownMenu that is built when it is first opened. A menu is some twelve components, a board shows one beside every
// column and every project, and most of them are never opened. Until then only its button is on the page, with what a screen
// reader hears of a closed menu.
//
// The button is the default slot, one element, as in UDropdownMenu. Every other slot and attribute goes to the menu.
defineOptions({ inheritAttrs: false })

const attrs = useAttrs()
const slots = defineSlots<Record<string, (props: Record<string, unknown>) => unknown>>()
const used = ref(false)

function open() {
  used.value = true
  // The menu starts open, so it does not say so itself.
  const listener = attrs['onUpdate:open'] as ((open: boolean) => void) | undefined
  listener?.(true)
}

function onClick(event: MouseEvent) {
  if (event.button !== 0 || event.ctrlKey) return
  event.preventDefault()
  open()
}

// The same keys that open UDropdownMenu. The key's own click is stopped, or it would close the menu again.
function onKeydown(event: KeyboardEvent) {
  if (!['Enter', ' ', 'ArrowDown'].includes(event.key)) return
  event.preventDefault()
  open()
}

const ClosedMenu: FunctionalComponent = () => {
  const button = (slots.default?.({ open: false }) as VNode[] | undefined)?.find(node => node.type !== Comment)
  return button && cloneVNode(button, {
    'aria-haspopup': 'menu',
    'aria-expanded': 'false',
    'data-state': 'closed',
    onClick,
    onKeydown
  })
}

const menuSlots = computed(() => Object.keys(slots).filter(name => name !== 'default'))
</script>

<template>
  <UDropdownMenu
    v-if="used"
    v-bind="$attrs"
    default-open
  >
    <template #default="slotProps">
      <slot v-bind="slotProps" />
    </template>
    <template
      v-for="name in menuSlots"
      :key="name"
      #[name]="slotProps"
    >
      <slot
        :name="name"
        v-bind="(slotProps as Record<string, unknown>)"
      />
    </template>
  </UDropdownMenu>
  <ClosedMenu v-else />
</template>
