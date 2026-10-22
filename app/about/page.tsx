import type { Metadata } from "next"
import Link from "next/link"
import { ArrowRight } from "lucide-react"

import { Button } from "@/components/ui/button"

export const metadata: Metadata = {
  title: "About Progress",
  description: "A personal tracker for nested tasks and habits whose progress rolls up the tree",
}

const GITHUB_URL = "https://github.com/satyasaibhushan/Progress"

const FEATURES = [
  "Tasks nest without limit, and completing a leaf moves the progress of every parent above it.",
  "Daily, weekly, monthly, and yearly habits with targets, streaks, and a calendar of each period.",
  "Groups and coloured labels organise tasks and habits, and children inherit them from their parents.",
  "Suggestions point at the task or habit falling furthest behind its schedule, weighted by importance.",
  "A read-only MCP server with OAuth lets an AI client read your tasks and habits with your consent.",
]

export default function AboutPage() {
  return (
    <main className="mx-auto max-w-5xl px-5 py-12 sm:py-16">
      <p className="text-sm font-semibold text-muted-foreground">Progress</p>
      <h1 className="mt-2 max-w-2xl text-3xl font-bold tracking-tight sm:text-4xl">
        Goals as task trees, habits as streaks, progress that adds up.
      </h1>
      <p className="mt-3 max-w-2xl text-muted-foreground">
        A personal tracker for nested tasks and recurring habits, with Google sign-in and your own data.
      </p>
      <div className="mt-6 flex flex-wrap gap-3">
        <Button asChild>
          <Link href="/">
            Open the app
            <ArrowRight />
          </Link>
        </Button>
        <Button asChild variant="outline">
          <a href={GITHUB_URL}>GitHub</a>
        </Button>
      </div>

      <figure className="mt-10 overflow-hidden rounded-xl border bg-card">
        <video
          className="block w-full"
          autoPlay
          loop
          muted
          playsInline
          poster="/demo/poster.png"
          aria-label="Progress demo: the dashboard, a task tree expanded, a leaf task ticked complete so its parents' progress moves, the habits calendar, and the dashboard again"
        >
          <source src="/demo/demo.webm" type="video/webm" />
          <source src="/demo/demo.mp4" type="video/mp4" />
        </video>
        <figcaption className="border-t px-4 py-2.5 text-xs text-muted-foreground">
          Recorded from the app with fictional data
        </figcaption>
      </figure>

      <section className="mt-10">
        <h2 className="text-lg font-semibold">What it does</h2>
        <ul className="mt-3 list-disc space-y-2 pl-5 text-muted-foreground">
          {FEATURES.map((feature) => (
            <li key={feature}>{feature}</li>
          ))}
        </ul>
      </section>
    </main>
  )
}
