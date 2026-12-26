export type ScheduledTask = {
  id: string;
  parentId: string | null;
  startDate: Date | null;
  deadline: Date | null;
};

export type EffectiveDateBounds = {
  minStartDate: Date | null;
  maxEndDate: Date | null;
};

export const UNBOUNDED: EffectiveDateBounds = { minStartDate: null, maxEndDate: null };

function laterDate(left: Date | null, right: Date | null): Date | null {
  if (!left) return right;
  if (!right) return left;
  return left > right ? left : right;
}

function earlierDate(left: Date | null, right: Date | null): Date | null {
  if (!left) return right;
  if (!right) return left;
  return left < right ? left : right;
}

export function combineDateBounds(
  parent: EffectiveDateBounds,
  startDate: Date | null,
  endDate: Date | null
): EffectiveDateBounds {
  return {
    minStartDate: laterDate(parent.minStartDate, startDate),
    maxEndDate: earlierDate(parent.maxEndDate, endDate),
  };
}

export function clampScheduleToBounds(
  startDate: Date | null,
  endDate: Date | null,
  bounds: EffectiveDateBounds
): { startDate: Date | null; endDate: Date | null } {
  let nextStart = startDate;
  let nextEnd = endDate;

  if (nextStart && bounds.minStartDate && nextStart < bounds.minStartDate) {
    nextStart = bounds.minStartDate;
  }
  if (nextStart && bounds.maxEndDate && nextStart > bounds.maxEndDate) {
    nextStart = bounds.maxEndDate;
  }
  if (nextEnd && bounds.maxEndDate && nextEnd > bounds.maxEndDate) {
    nextEnd = bounds.maxEndDate;
  }
  if (nextEnd && bounds.minStartDate && nextEnd < bounds.minStartDate) {
    nextEnd = bounds.minStartDate;
  }
  if (nextStart && nextEnd && nextStart > nextEnd) {
    nextEnd = nextStart;
  }

  return { startDate: nextStart, endDate: nextEnd };
}

export function deriveEffectiveTaskBounds(
  tasks: ScheduledTask[]
): Map<string, EffectiveDateBounds> {
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const boundsByTaskId = new Map<string, EffectiveDateBounds>();
  const visiting = new Set<string>();

  const derive = (taskId: string): EffectiveDateBounds => {
    const cached = boundsByTaskId.get(taskId);
    if (cached) return cached;
    if (visiting.has(taskId)) throw new Error(`Task hierarchy contains a cycle at ${taskId}`);
    visiting.add(taskId);
    const task = taskById.get(taskId);
    const parentBounds = task?.parentId && taskById.has(task.parentId)
      ? derive(task.parentId)
      : { minStartDate: null, maxEndDate: null };
    const bounds = combineDateBounds(
      parentBounds,
      task?.startDate || null,
      task?.deadline || null
    );
    visiting.delete(taskId);
    boundsByTaskId.set(taskId, bounds);
    return bounds;
  };

  tasks.forEach((task) => derive(task.id));
  return boundsByTaskId;
}

/**
 * Clamp used when an ancestor's schedule changes. Unlike clampScheduleToBounds
 * it only pulls in dates that cross the bound they belong to, and leaves an
 * already inconsistent schedule alone unless this change clamped it.
 */
export function clampScheduleToChangedAncestor(
  startDate: Date | null,
  endDate: Date | null,
  bounds: EffectiveDateBounds
): { startDate: Date | null; endDate: Date | null } {
  const { minStartDate, maxEndDate } = bounds;
  let nextStart = startDate;
  let nextEnd = endDate;
  let clamped = false;

  if (minStartDate && nextStart && nextStart < minStartDate) {
    nextStart = minStartDate;
    clamped = true;
  }
  if (maxEndDate && nextEnd && nextEnd > maxEndDate) {
    nextEnd = maxEndDate;
    clamped = true;
  }
  if (clamped && nextStart && nextEnd && nextStart > nextEnd) {
    if (maxEndDate && nextStart > maxEndDate) nextStart = maxEndDate;
    nextEnd = nextStart;
  }

  return { startDate: nextStart, endDate: nextEnd };
}

/** Clamps every schedule to its ancestors' already repaired bounds, top down. */
export function deriveRepairedSchedules(
  tasks: ScheduledTask[]
): Map<string, { startDate: Date | null; deadline: Date | null; bounds: EffectiveDateBounds }> {
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const repaired = new Map<
    string,
    { startDate: Date | null; deadline: Date | null; bounds: EffectiveDateBounds }
  >();
  const visiting = new Set<string>();

  const repair = (task: ScheduledTask): EffectiveDateBounds => {
    const cached = repaired.get(task.id);
    if (cached) return cached.bounds;
    if (visiting.has(task.id)) throw new Error(`Task hierarchy contains a cycle at ${task.id}`);
    visiting.add(task.id);
    const parent = task.parentId ? taskById.get(task.parentId) : undefined;
    const parentBounds = parent ? repair(parent) : UNBOUNDED;
    const { startDate, endDate } = clampScheduleToBounds(task.startDate, task.deadline, parentBounds);
    const bounds = combineDateBounds(parentBounds, startDate, endDate);
    visiting.delete(task.id);
    repaired.set(task.id, { startDate, deadline: endDate, bounds });
    return bounds;
  };

  tasks.forEach(repair);
  return repaired;
}
