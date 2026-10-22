// Seeds the local demo database through the app's own REST API, so every row passes the same validation
// and progress inheritance as real use. All names and content are fictional.
//   DEMO_SESSION_TOKEN=<session token> node scripts/demo/seed.mjs [http://localhost:3000]
// Prerequisite: node scripts/demo/setup.mjs, which creates the user and prints the session token.
const base = process.argv[2] ?? "http://localhost:3000";
const token = process.env.DEMO_SESSION_TOKEN;
if (!token) throw new Error("Set DEMO_SESSION_TOKEN to the seeded authjs.session-token value");

const headers = { cookie: `authjs.session-token=${token}`, "content-type": "application/json" };
async function api(method, path, body) {
  const response = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${method} ${path} -> ${response.status} ${JSON.stringify(json)}`);
  return json.data ?? json;
}

const day = (offset) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toISOString().slice(0, 10);
};

const existing = await api("GET", "/api/tasks?parentId=null&limit=1");
if ((existing.items ?? existing).length) {
  console.log("demo data already present; nothing seeded");
  process.exit(0);
}

const groups = {};
for (const [name, description, color] of [
  ["Portfolio", "Public site and project write-ups", "#6366f1"],
  ["Health", "Training block and sleep", "#10b981"],
  ["Piano", "Grade 3 pieces and theory", "#f59e0b"],
]) groups[name] = await api("POST", "/api/groups", { name, description, color });

const labels = {};
for (const [name, color] of [["deep work", "#8b5cf6"], ["errand", "#64748b"], ["writing", "#ec4899"], ["morning", "#0ea5e9"]])
  labels[name] = await api("POST", "/api/labels", { name, color });

const task = (body) => api("POST", "/api/tasks", body);
const launch = await task({ title: "Launch the portfolio site", importance: 90, groupId: groups.Portfolio.id, startDate: day(-12), deadline: day(9), labelIds: [labels["deep work"].id] });
const demos = await task({ title: "Record product demos", importance: 80, parentId: launch.id, deadline: day(4) });
for (const [title, progress] of [["HindSight inbox", 100], ["Kairo health ledger", 100], ["Tempo timer", 60], ["Progress tasks", 0]])
  await task({ title: `Capture ${title}`, importance: 60, parentId: demos.id, progress });
const copy = await task({ title: "Write project summaries", importance: 70, parentId: launch.id, deadline: day(6), labelIds: [labels.writing.id] });
await task({ title: "Draft the about page", importance: 50, parentId: copy.id, progress: 100 });
await task({ title: "Edit project blurbs to two lines", importance: 55, parentId: copy.id, progress: 40 });
await task({ title: "Check the mobile layout", importance: 40, parentId: launch.id, progress: 0, deadline: day(8) });

const block = await task({ title: "Run a 10k in under 55 minutes", importance: 75, groupId: groups.Health.id, startDate: day(-30), deadline: day(45) });
await task({ title: "Book the race entry", importance: 30, parentId: block.id, progress: 100, labelIds: [labels.errand.id] });
await task({ title: "Long run every Sunday", importance: 60, parentId: block.id, progress: 50 });
await task({ title: "Replace running shoes", importance: 20, parentId: block.id, progress: 0, labelIds: [labels.errand.id] });

const recital = await task({ title: "Learn Clair de Lune, first page", importance: 65, groupId: groups.Piano.id, deadline: day(30) });
await task({ title: "Right hand, bars 1-14", importance: 50, parentId: recital.id, progress: 80 });
await task({ title: "Left hand, bars 1-14", importance: 50, parentId: recital.id, progress: 35 });
await task({ title: "Hands together at half tempo", importance: 50, parentId: recital.id, progress: 0 });

await task({ title: "Renew passport", importance: 85, deadline: day(2), labelIds: [labels.errand.id] });
await task({ title: "Plan the Goa trip", importance: 35, startDate: day(20), deadline: day(40) });

const habit = (body) => api("POST", "/api/habits", body);
const habits = [
  await habit({ title: "Morning run", type: "WEEKLY", targetCount: 12, countPerPeriod: 3, groupId: groups.Health.id, parentTaskId: block.id, labelIds: [labels.morning.id], startDate: day(-28) }),
  await habit({ title: "Practice piano 20 min", type: "DAILY", targetCount: 30, groupId: groups.Piano.id, parentTaskId: recital.id, startDate: day(-28) }),
  await habit({ title: "Read 10 pages", type: "DAILY", targetCount: 60, startDate: day(-28), labelIds: [labels.morning.id] }),
  await habit({ title: "Write 300 words", type: "WEEKLY", targetCount: 20, countPerPeriod: 4, groupId: groups.Portfolio.id, labelIds: [labels.writing.id], startDate: day(-28) }),
];
// Deterministic log pattern over the last four weeks: each habit has its own rhythm and some misses.
const pattern = [[1, 3, 5], [0, 1, 2, 3, 4, 5, 6], [0, 2, 3, 4, 6], [0, 1, 3, 5]];
for (let offset = -27; offset <= 0; offset += 1) {
  const weekday = (new Date(Date.now() + offset * 86400000).getDay() + 7) % 7;
  for (const [index, h] of habits.entries()) {
    if (!pattern[index].includes(weekday)) continue;
    if ((offset * 7 + index * 3) % 11 === 0) continue; // a few honest misses
    await api("POST", `/api/habits/${h.id}/log`, { date: day(offset), count: 1 });
  }
}
console.log("seeded demo groups, labels, tasks, habits, and habit logs");
