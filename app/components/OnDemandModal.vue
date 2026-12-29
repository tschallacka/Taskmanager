<script setup lang="ts">
// A UModal that is built when it is first opened, and then stays, so it closes with its animation. For the dialogs that
// belong to a page and are seldom needed: confirmations mostly. It has no button of its own; `open` decides.
defineOptions({ inheritAttrs: false })

const props = defineProps<{ open: boolean }>()
const slots = defineSlots<Record<string, (props: Record<string, unknown>) => unknown>>()
const used = ref(props.open)
watch(() => props.open, (open) => {
  if (open) used.value = true
})
</script>

<template>
  <UModal
    v-if="used"
    v-bind="$attrs"
    :open="open"
  >
    <template
      v-for="(_, name) in slots"
      :key="name"
      #[name]="slotProps"
    >
      <slot
        :name="name"
        v-bind="(slotProps as Record<string, unknown>)"
      />
    </template>
  </UModal>
</template>
