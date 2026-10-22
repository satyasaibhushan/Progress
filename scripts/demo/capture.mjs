// Records the product demo into docs/demo/ against a running local app seeded by scripts/demo/seed.mjs:
//   poster.png (Tasks page), demo.webm (recorded session), demo.mp4 and demo.gif (ffmpeg copies).
//   DEMO_SESSION_TOKEN=<session token> node scripts/demo/capture.mjs [http://localhost:3000]
// Playwright is not a project dependency: set PLAYWRIGHT_MODULE to its entry file. ffmpeg is optional.
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const base = process.argv[2] ?? "http://localhost:3000";
const token = process.env.DEMO_SESSION_TOKEN;
if (!token) throw new Error("Set DEMO_SESSION_TOKEN to the seeded authjs.session-token value");
const OUT = fileURLToPath(new URL("../../docs/demo/", import.meta.url));
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright").then((m) => m.default ?? m);

const SIZE = { width: 1280, height: 800 };
// The recording completes one leaf task; put it back first so reruns start from the seeded state.
const headers = { cookie: `authjs.session-token=${token}`, "content-type": "application/json" };
const tree = await fetch(`${base}/api/tasks?include=children`, { headers }).then((r) => r.json());
const flatten = (tasks) => tasks.flatMap((t) => [t, ...flatten(t.children ?? [])]);
const target = flatten(tree.data?.items ?? tree.data ?? []).find((t) => t.title === "Capture Progress tasks");
if (!target) throw new Error("Seeded task 'Capture Progress tasks' not found; run scripts/demo/seed.mjs first");
if (target.progress) await fetch(`${base}/api/tasks/${target.id}`, { method: "PUT", headers, body: JSON.stringify({ progress: 0 }) });

mkdirSync(OUT, { recursive: true });
rmSync(`${OUT}frames`, { recursive: true, force: true });
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: SIZE, recordVideo: { dir: `${OUT}frames`, size: SIZE } });
await ctx.addCookies([{ name: "authjs.session-token", value: token, url: base }]);
// The Next.js dev-tools badge is not part of the product.
await ctx.addInitScript(() => {
  const style = document.createElement("style");
  style.textContent = "nextjs-portal{display:none!important}";
  document.documentElement.append(style);
});
const page = await ctx.newPage();
const settle = (ms) => page.waitForTimeout(ms);
try {
  await page.goto(`${base}/`);
  await page.getByText("Progress by Group").waitFor();
  await settle(2200);
  await page.getByRole("link", { name: "Tasks" }).click();
  await page.getByRole("button", { name: "Expand Launch the portfolio site" }).waitFor();
  await settle(1200);
  await page.getByRole("button", { name: "Expand Launch the portfolio site" }).click();
  await settle(900);
  await page.getByRole("button", { name: "Expand Record product demos" }).click();
  await settle(1400);
  await page.screenshot({ path: `${OUT}poster.png` });
  // Completing a leaf task moves the parents' progress with it.
  await page.getByRole("button", { name: "Mark Capture Progress tasks as complete" }).click();
  await settle(2200);
  await page.getByRole("link", { name: "Habits" }).click();
  await settle(2600);
  await page.getByRole("link", { name: "Dashboard" }).click();
  await page.getByText("Progress by Group").waitFor();
  await settle(2200);
} finally {
  await ctx.close();
  await browser.close();
}

const [webm] = readdirSync(`${OUT}frames`).filter((f) => f.endsWith(".webm"));
renameSync(`${OUT}frames/${webm}`, `${OUT}demo.webm`);
rmSync(`${OUT}frames`, { recursive: true, force: true });
console.log("wrote docs/demo/poster.png docs/demo/demo.webm");

const ffmpeg = (args) => spawnSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", ...args], { stdio: "inherit" });
if (spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).error) {
  console.log("ffmpeg not found: skipped docs/demo/demo.mp4 and docs/demo/demo.gif");
} else {
  ffmpeg(["-i", `${OUT}demo.webm`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "23", "-movflags", "+faststart", `${OUT}demo.mp4`]);
  ffmpeg(["-i", `${OUT}demo.webm`, "-vf", "fps=10,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer:bayer_scale=5", "-loop", "0", `${OUT}demo.gif`]);
  console.log("wrote docs/demo/demo.mp4 docs/demo/demo.gif");
}
