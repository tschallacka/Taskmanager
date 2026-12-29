import { defineComponent, h, shallowReactive, type Component } from 'vue'
import { addIcon, getIcon } from '@iconify/vue'
import { iconToSVG } from '@iconify/utils/lib/svg/build'
import { initClientBundle, loadIcon } from '@nuxt/icon/runtime/components/shared.js'
import { useAppConfig } from '#imports'

// Takes the place of Nuxt UI's Icon.vue, also inside its own buttons and menus (the `light-icon` plugin in nuxt.config.ts).
// The one that comes with it makes three components for every icon, and draws each name as a mask: the browser opens a document
// of its own for every one of those. A board has some 250 icons on its first screen. This one is a single inline <svg>.

export interface IconNames {
  collections: string[]
  aliases?: Record<string, string>
  cssSelectorPrefix: string
}

interface Drawing {
  attributes: Record<string, string>
  body: string
}

// Null while an icon that did not come with the app's code is on its way: its element is there, empty, at its size.
const drawings = shallowReactive(new Map<string, Drawing | null>())

/** `i-lucide-circle-check` is the icon `lucide:circle-check`. */
export function resolveIconName(name: string, options: IconNames): string {
  const bare = name.startsWith(options.cssSelectorPrefix) ? name.slice(options.cssSelectorPrefix.length) : name
  const resolved = options.aliases?.[bare] || bare
  if (resolved.includes(':')) return resolved
  // The longest first, so a collection whose name starts with that of another is not mistaken for it.
  const collection = [...options.collections].sort((a, b) => b.length - a.length).find(c => resolved.startsWith(`${c}-`))
  return collection ? `${collection}:${resolved.slice(collection.length + 1)}` : resolved
}

function draw(icon: NonNullable<ReturnType<typeof getIcon>>): Drawing {
  const { attributes, body } = iconToSVG(icon, { height: '1em' })
  return { attributes: { ...attributes }, body }
}

function drawingOf(name: string, options: IconNames): Drawing | null {
  const known = drawings.get(name)
  if (known !== undefined) return known
  // The icons that came with the app's code are unpacked once, before the first is looked up.
  initClientBundle(addIcon)
  const resolved = resolveIconName(name, options)
  const icon = getIcon(resolved)
  const drawing = icon ? draw(icon) : null
  drawings.set(name, drawing)
  if (!icon) {
    loadIcon(resolved, -1).then((loaded) => {
      if (loaded) drawings.set(name, draw(loaded))
    }).catch(() => {})
  }
  return drawing
}

export default defineComponent({
  name: 'UIcon',
  props: {
    name: { type: null as unknown as () => string | Component, required: true },
    // Part of Nuxt UI's Icon. Every icon here is drawn the same way.
    mode: { type: String, required: false },
    size: { type: [String, Number], required: false },
    customize: { type: null, required: false }
  },
  setup(props) {
    const options = useAppConfig().icon as unknown as IconNames
    return () => {
      const { name, size } = props
      if (!name) return null
      if (typeof name !== 'string') return h(name)
      const drawing = drawingOf(name, options)
      return h('svg', {
        ...(drawing?.attributes ?? { width: '1em', height: '1em' }),
        'class': ['iconify', name],
        'aria-hidden': true,
        'style': size ? { fontSize: Number.isNaN(+size) ? String(size) : `${size}px` } : undefined,
        // From the icon collections in this build, never from anything a person wrote.
        'innerHTML': drawing?.body ?? ''
      })
    }
  }
})
