// The app names a new row itself, so a card, a column or a comment is on screen before the server has it (app/utils/boardWrites.ts,
// newRowId). The name has the form of the server's own ids (genId); anything else is refused, and a taken one never touches
// the row that has it.

const CLIENT_ID = /^[a-z0-9]{16,32}$/

/** The id for a new row: the caller's when it sent one, else a fresh one. */
export function newRowIdFrom(sent: unknown, fresh: () => string): string {
  if (sent === undefined || sent === null) return fresh()
  if (typeof sent !== 'string' || !CLIENT_ID.test(sent)) throw createError({ statusCode: 400, message: 'That id cannot be used' })
  return sent
}

/** An insert that found its id taken returned no row. */
export function requireInserted<T>(row: T | undefined): T {
  if (!row) throw createError({ statusCode: 409, message: 'That id is already in use' })
  return row
}
