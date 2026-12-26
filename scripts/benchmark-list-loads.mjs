/**
 * Mount the page controllers with both response orders. No browser or DB.
 * Install react-test-renderer matching the app's React version in a scratch
 * directory and set RENDERER_PATH to its absolute module path. Then run
 * node --import tsx scripts/benchmark-list-loads.mjs (BASELINE=1 on main).
 */
import assert from "node:assert/strict"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const React = require("react")
const renderer = require.resolve(process.env.RENDERER_PATH ?? "react-test-renderer")
// A separate install has its own peer copy. Both sides must share the dispatcher.
require.cache[createRequire(renderer).resolve("react")] = require.cache[require.resolve("react")]
const { act, create } = require(renderer)
globalThis.IS_REACT_ACT_ENVIRONMENT = true

function stub(path, exports) {
  const filename = require.resolve(path)
  require.cache[filename] = { filename, loaded: true, exports }
}

const noop = () => null
const dashboard = "../app/(dashboard)"
stub("next/navigation", { useRouter: noop, useSearchParams: () => new URLSearchParams(), usePathname: () => "" })
stub(`${dashboard}/layout.tsx`, { useHeaderAction: () => ({ setHeaderRightAction: noop, setHeaderSubtitle: noop }) })
stub("../lib/use-day-rollover.ts", { useDayRollover: () => "2026-01-01" })
for (const [path, component] of Object.entries({
  "tasks/_components/task-tabs-panel": "TaskTabsPanel",
  "tasks/_components/task-dialogs": "TaskDialogs",
  "habits/_components/habit-list-panel": "HabitListPanel",
  "habits/_components/selected-habit-panel": "SelectedHabitPanel",
  "habits/_components/habit-dialogs": "HabitDialogs",
})) stub(`${dashboard}/${path}.tsx`, { [component]: noop })

const { TasksPageContent } = require(`${dashboard}/tasks/_components/task-status-tab-content.tsx`)
const { HabitsPageContent } = require(`${dashboard}/habits/_components/habit-detail-panel.tsx`)

async function measure(page, metadataFirst) {
  const metadata = Promise.withResolvers()
  const list = Promise.withResolvers()
  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    calls.push(url)
    if (url.includes("paginate")) {
      await list.promise
      return Response.json({ data: [{ id: "first", targetCount: 2 }], statusCounts: { active: 1, future: 0, completed: 0 } })
    }
    if (!url.includes("/log")) await metadata.promise
    return Response.json({ data: [] })
  }

  let root
  try {
    await act(async () => { root = create(React.createElement(page)) })
    const order = metadataFirst ? [metadata, list] : [list, metadata]
    for (const request of order) await act(async () => request.resolve())
    const lists = calls.filter((url) => url.includes("paginate")).length
    const logs = calls.filter((url) => url.startsWith("/api/habits/first/log")).length
    console.log(page.name, metadataFirst ? "metadata first" : "list first", { lists, logs })
    if (!process.env.BASELINE) {
      assert.equal(lists, 1)
      assert.equal(logs, page === HabitsPageContent ? 1 : 0)
    }
  } finally {
    await act(async () => root?.unmount())
    globalThis.fetch = originalFetch
  }
}

for (const page of [TasksPageContent, HabitsPageContent]) {
  await measure(page, true)
  await measure(page, false)
}
