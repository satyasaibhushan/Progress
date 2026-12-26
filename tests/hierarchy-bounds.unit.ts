import assert from "node:assert/strict";
import test from "node:test";
import {
  clampScheduleToChangedAncestor,
  deriveEffectiveTaskBounds,
  deriveRepairedSchedules,
} from "../lib/hierarchy-bounds";

const day = (value: string | null) => (value ? new Date(`2026-${value}T00:00:00.000Z`) : null);
const key = (value: Date | null) => value?.toISOString().slice(5, 10) ?? null;

test("date bounds pass through ancestors whose own dates are empty", () => {
  const bounds = deriveEffectiveTaskBounds([
    {
      id: "root",
      parentId: null,
      startDate: new Date("2026-02-01T00:00:00.000Z"),
      deadline: new Date("2026-12-31T00:00:00.000Z"),
    },
    { id: "middle", parentId: "root", startDate: null, deadline: null },
    {
      id: "leaf",
      parentId: "middle",
      startDate: new Date("2026-03-01T00:00:00.000Z"),
      deadline: new Date("2026-11-30T00:00:00.000Z"),
    },
  ]);

  assert.equal(bounds.get("middle")?.minStartDate?.toISOString(), "2026-02-01T00:00:00.000Z");
  assert.equal(bounds.get("middle")?.maxEndDate?.toISOString(), "2026-12-31T00:00:00.000Z");
  assert.equal(bounds.get("leaf")?.minStartDate?.toISOString(), "2026-03-01T00:00:00.000Z");
  assert.equal(bounds.get("leaf")?.maxEndDate?.toISOString(), "2026-11-30T00:00:00.000Z");
});

test("the strictest date in an ancestry chain wins", () => {
  const bounds = deriveEffectiveTaskBounds([
    {
      id: "root",
      parentId: null,
      startDate: new Date("2026-02-01T00:00:00.000Z"),
      deadline: new Date("2026-12-31T00:00:00.000Z"),
    },
    {
      id: "child",
      parentId: "root",
      startDate: new Date("2026-04-01T00:00:00.000Z"),
      deadline: new Date("2026-09-30T00:00:00.000Z"),
    },
  ]);

  assert.equal(bounds.get("child")?.minStartDate?.toISOString(), "2026-04-01T00:00:00.000Z");
  assert.equal(bounds.get("child")?.maxEndDate?.toISOString(), "2026-09-30T00:00:00.000Z");
});

test("a changed ancestor pulls in only the dates that cross their own bound", () => {
  const clamp = (start: string | null, end: string | null, min: string | null, max: string | null) => {
    const { startDate, endDate } = clampScheduleToChangedAncestor(day(start), day(end), {
      minStartDate: day(min),
      maxEndDate: day(max),
    });
    return [key(startDate), key(endDate)];
  };

  assert.deepEqual(clamp("01-01", "12-31", "02-01", "11-30"), ["02-01", "11-30"]);
  assert.deepEqual(clamp("03-01", "04-01", "02-01", "11-30"), ["03-01", "04-01"]);
  assert.deepEqual(clamp(null, "12-31", "02-01", null), [null, "12-31"]);
  // Clamping one side past the other collapses the schedule onto the bound.
  assert.deepEqual(clamp("01-01", "01-15", "02-01", null), ["02-01", "02-01"]);
  assert.deepEqual(clamp("06-01", "07-01", null, "05-01"), ["05-01", "05-01"]);
  // A start beyond the end bound is left for the full repair when nothing was clamped.
  assert.deepEqual(clamp("06-01", null, null, "05-01"), ["06-01", null]);
});

test("schedule repair clamps against ancestors that were themselves repaired", () => {
  const repaired = deriveRepairedSchedules([
    { id: "leaf", parentId: "middle", startDate: day("01-01"), deadline: day("12-31") },
    { id: "middle", parentId: "root", startDate: day("01-15"), deadline: day("08-01") },
    { id: "root", parentId: null, startDate: day("02-01"), deadline: day("09-30") },
  ]);

  const dates = (id: string) => [key(repaired.get(id)!.startDate), key(repaired.get(id)!.deadline)];
  assert.deepEqual(dates("middle"), ["02-01", "08-01"]);
  assert.deepEqual(dates("leaf"), ["02-01", "08-01"]);
});
