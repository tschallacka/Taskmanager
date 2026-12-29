import { keepPicture } from './kept'

// A still picture of a board: its markup as it was drawn, kept on the device. On the next visit the page shows it at once,
// before the app's code has run (app/spa-loading-template.html), and the app takes its place when it has drawn the board.
//
// The markup is written out again from a list of known elements and attributes, not copied: no script, no link, no handler and
// no id can be in it, and text is always text.

const ELEMENTS = new Set(['div', 'section', 'header', 'nav', 'main', 'aside', 'span', 'p', 'h1', 'h2', 'h3', 'ul', 'ol', 'li', 'button', 'img', 'input', 'textarea', 'svg', 'g', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'ellipse'])
const EMPTY = new Set(['img', 'input'])
const ATTRIBUTES = new Set(['class', 'style', 'type', 'placeholder', 'rows', 'width', 'height', 'viewBox', 'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'd', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'x1', 'x2', 'y1', 'y2', 'points', 'transform', 'data-slot', 'data-state', 'data-orientation', 'data-size', 'data-collapsed', 'data-card-id'])

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Below this many pixels under the screen nothing is drawn: it would only make the picture heavy. */
const MARGIN = 200

export function pictureOf(root: Element, height = Number.POSITIVE_INFINITY): string {
  const parts: string[] = []
  const visit = (node: Node) => {
    if (node.nodeType === 3) {
      parts.push(escape(node.textContent ?? ''))
      return
    }
    if (node.nodeType !== 1) return
    const element = node as Element
    const written = element.tagName.toLowerCase()
    // A link is drawn as it looks, and does nothing.
    const tag = written === 'a' ? 'span' : written
    if (!ELEMENTS.has(tag)) return
    if (height !== Number.POSITIVE_INFINITY && element.getBoundingClientRect().top > height + MARGIN) return
    parts.push('<', tag)
    for (const { name, value } of element.attributes) {
      if (ATTRIBUTES.has(name)) parts.push(' ', name, '="', escape(value), '"')
    }
    if (tag === 'img') {
      const src = element.getAttribute('src') ?? ''
      // The app's own images only.
      if (/^\/(?!\/)/.test(src)) parts.push(' src="', escape(src), '" alt=""')
    }
    if (tag === 'button') parts.push(' tabindex="-1"')
    parts.push('>')
    if (EMPTY.has(tag)) return
    if (tag !== 'textarea') element.childNodes.forEach(visit)
    parts.push('</', tag, '>')
  }
  root.childNodes.forEach(visit)
  return parts.join('')
}

// The rules the app adds while it runs: the colours the person chose and the icons it used. The rest is in its one style file.
function addedRules(): string {
  const rules: string[] = []
  for (const sheet of [...document.styleSheets, ...(document.adoptedStyleSheets ?? [])]) {
    if (sheet.href) continue
    try {
      for (const rule of sheet.cssRules) rules.push(rule.cssText)
    } catch {
      // A sheet that may not be read is left out.
    }
  }
  return rules.join('\n')
}

/** Takes the picture of the page as it is on screen, for the next visit to this address. */
export function takePicture(path: string) {
  const root = document.querySelector('#__nuxt')
  if (!root || document.visibilityState !== 'visible') return
  keepPicture(path, {
    html: pictureOf(root, window.innerHeight),
    css: addedRules(),
    width: window.innerWidth,
    dark: document.documentElement.classList.contains('dark')
  })
}

/** The app has drawn the page: the picture goes. Gives the card that was clicked on it, if one was. */
export function endPicture(): string | null {
  const host = globalThis as { __tmPicture?: { end: () => string | null } }
  const clicked = host.__tmPicture?.end() ?? null
  host.__tmPicture = undefined
  return clicked
}
