import { Node, mergeAttributes } from '@tiptap/core'
import Suggestion, { type SuggestionMatch, type Trigger } from '@tiptap/suggestion'
import { PluginKey } from '@tiptap/pm/state'
import { VueRenderer } from '@tiptap/vue-3'
import { computePosition, flip, offset, shift } from '@floating-ui/dom'
import DateSuggestionList from '~/components/DateSuggestionList.vue'
import { formatDateMention, fullDateMention, isPastDateMention } from '~/utils/dateMentionText'
import { suggestDates, type DateItem } from '~/utils/editor/date-parser'

// ─── Matching what is typed after `@` ─────────────────────────

// Dates take spaces ("next friday", "in 3 days"), which a suggestion normally
// ends at. So the text after `@` is matched by hand: up to four words, and once
// there is a space only for as long as it still reads as a date — typing on
// past "@tomorrow we ship" lets go of the menu instead of trailing it along.
function findDateMatch({ $position }: Trigger): SuggestionMatch {
  const before = $position.nodeBefore
  if (!before?.isText || !before.text) return null

  const match = /(?:^|\s)@([\w:./-]*(?: [\w:./-]*){0,3})$/.exec(before.text)
  if (!match) return null
  const query = match[1]!
  if (query.includes(' ') && !suggestDates(query).length) return null

  const to = $position.pos
  const from = to - query.length - 1
  return { range: { from, to }, query, text: `@${query}` }
}

// ─── DateMention Tiptap node ──────────────────────────────────

const dateMentionKey = new PluginKey('dateMention')

export const DateMention = Node.create({
  name: 'dateMention',
  group: 'inline',
  inline: true,
  selectable: true,
  atom: true,

  addAttributes() {
    return { date: { default: null } }
  },

  parseHTML() {
    return [{ tag: 'span[data-date-mention]' }]
  },

  renderHTML({ node, HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, {
      'data-date-mention': node.attrs.date,
      'class': 'date-mention'
    }), formatDateMention(node.attrs.date)]
  },

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('span')
      dom.setAttribute('data-date-mention', node.attrs.date)
      dom.className = 'date-mention'

      const update = () => {
        const date = new Date(node.attrs.date)
        dom.textContent = formatDateMention(node.attrs.date)
        dom.title = fullDateMention(date)
        dom.classList.toggle('date-mention-past', isPastDateMention(date))
      }
      update()
      // Relative labels ("in 20m", "today") go stale while the editor is open.
      const timer = setInterval(update, 30000)
      return {
        dom,
        destroy() {
          clearInterval(timer)
        }
      }
    }
  },

  addProseMirrorPlugins() {
    return [
      Suggestion<DateItem>({
        pluginKey: dateMentionKey,
        editor: this.editor,
        char: '@',
        findSuggestionMatch: findDateMatch,
        items: ({ query }) => suggestDates(query),

        render: () => {
          let renderer: VueRenderer | null = null
          let host: HTMLElement | null = null

          const reposition = (clientRect?: (() => DOMRect | null) | null) => {
            if (!clientRect || !host) return
            const reference = { getBoundingClientRect: () => clientRect() ?? new DOMRect() }
            computePosition(reference, host, {
              placement: 'bottom-start',
              strategy: 'absolute',
              middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 })]
            }).then(({ x, y }) => {
              if (host) Object.assign(host.style, { left: `${x}px`, top: `${y}px` })
            })
          }

          const close = () => {
            renderer?.destroy()
            host?.remove()
            renderer = null
            host = null
          }

          return {
            onStart(props) {
              renderer = new VueRenderer(DateSuggestionList, { props, editor: props.editor })
              // The list is mounted inside the editor rather than on the body:
              // around a modal panel (the task drawer) only what is inside the
              // panel takes pointer events.
              host = document.createElement('div')
              host.style.position = 'absolute'
              host.style.zIndex = '50'
              // Keeps the caret in the editor while an item is clicked.
              host.addEventListener('mousedown', event => event.preventDefault())
              if (renderer.element) host.appendChild(renderer.element)
              props.editor.view.dom.parentElement?.appendChild(host)
              reposition(props.clientRect)
            },
            onUpdate(props) {
              renderer?.updateProps(props)
              reposition(props.clientRect)
            },
            onKeyDown({ event }) {
              if (event.key === 'Escape') {
                close()
                return true
              }
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              return (renderer?.ref as any)?.onKeyDown(event) ?? false
            },
            onExit: close
          }
        },

        command: ({ editor, range, props: item }) => {
          editor.chain().focus()
            .deleteRange(range)
            .insertContent([{ type: 'dateMention', attrs: { date: item.date } }, { type: 'text', text: ' ' }])
            .run()
        }
      })
    ]
  }
})
