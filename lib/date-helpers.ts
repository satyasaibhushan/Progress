/**
 * Helper functions for date-related logic
 */
import { parseISO } from "date-fns"

function toComparableDate(value: Date | string): Date {
  if (typeof value === "string") {
    return parseISO(value)
  }
  return new Date(value)
}

/**
 * Check if a start date is in the future (task/habit hasn't started yet)
 */
export function isPending(startDate: Date | string | null | undefined): boolean {
  if (!startDate) return false

  const start = toComparableDate(startDate)
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  start.setHours(0, 0, 0, 0)

  return start > today
}

/**
 * Calculate ideal progress based on start date and deadline
 * Returns a percentage (0-100) of how much should be completed by now
 */
export function calculateIdealProgress(
  startDate: Date | string | null | undefined,
  deadline: Date | string | null | undefined
): number | null {
  if (!startDate || !deadline) return null

  const start = toComparableDate(startDate)
  const end = toComparableDate(deadline)
  const now = new Date()

  start.setHours(0, 0, 0, 0)
  end.setHours(23, 59, 59, 999)
  now.setHours(0, 0, 0, 0)

  // If we haven't started yet, ideal progress is 0
  if (now < start) return 0

  // If deadline has passed, ideal progress is 100
  if (now > end) return 100

  // Calculate progress based on time elapsed
  const totalDuration = end.getTime() - start.getTime()
  const elapsed = now.getTime() - start.getTime()

  if (totalDuration <= 0) return 100

  return Math.min(100, Math.max(0, (elapsed / totalDuration) * 100))
}
