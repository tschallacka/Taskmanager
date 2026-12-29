// The task panel's width: the one the person dragged it to, within what the screen has.
export const PANEL_DEFAULT_WIDTH = 620
export const PANEL_MIN_WIDTH = 400

export const panelMaxWidth = (screen: number) => Math.max(PANEL_MIN_WIDTH, screen - 24)

export function panelWidth(stored: number | null, screen: number): number {
  return Math.min(stored ?? PANEL_DEFAULT_WIDTH, panelMaxWidth(screen))
}
