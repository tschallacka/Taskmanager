import {
  format,
  isToday,
  isTomorrow,
  isYesterday,
  differenceInCalendarDays,
  differenceInMinutes
} from 'date-fns'

// How a date reads on a card and in the text. Apart from the editor's own part (composables/useDateMention.ts): every card
// uses this, and with the two in one file a board loaded the whole text editor.

function hasTime(date: Date): boolean {
  return date.getHours() !== 0 || date.getMinutes() !== 0
}

function formatDay(date: Date, now: Date): string {
  if (isToday(date)) return 'today'
  if (isTomorrow(date)) return 'tomorrow'
  if (isYesterday(date)) return 'yesterday'

  const diff = differenceInCalendarDays(date, now)
  if (diff > 1 && diff < 7) return format(date, 'EEEE')
  if (diff < -1 && diff > -7) return `${Math.abs(diff)} days ago`

  return format(date, date.getFullYear() === now.getFullYear() ? 'MMM d' : 'MMM d, yyyy')
}

// The chip reads the way the date would be said today: "tomorrow", "Friday",
// "Oct 3", and with a time "tomorrow 15:00" — or "in 20m" when it is close.
export function formatDateMention(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return 'date'
  const now = new Date()
  if (!hasTime(date)) return formatDay(date, now)

  const minutes = differenceInMinutes(date, now)
  if (Math.abs(minutes) < 1) return 'now'
  if (minutes > 0 && minutes < 60) return `in ${minutes}m`
  if (minutes < 0 && minutes > -60) return `${Math.abs(minutes)}m ago`
  return `${formatDay(date, now)} ${format(date, 'HH:mm')}`
}

export function fullDateMention(date: Date): string {
  return format(date, hasTime(date) ? 'EEEE, MMMM d, yyyy · HH:mm' : 'EEEE, MMMM d, yyyy')
}

// Whether the date is behind us, so a missed one can look missed.
export function isPastDateMention(date: Date): boolean {
  return hasTime(date) ? date.getTime() < Date.now() : differenceInCalendarDays(date, new Date()) < 0
}
