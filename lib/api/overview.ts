import type { loadOverview } from "@/lib/server/domain/overview"

export type Overview = Awaited<ReturnType<typeof loadOverview>>

export async function getOverview(): Promise<Overview> {
  const response = await fetch("/api/overview")
  if (!response.ok) throw new Error(`Failed to load overview (HTTP ${response.status})`)
  return (await response.json()).data
}
