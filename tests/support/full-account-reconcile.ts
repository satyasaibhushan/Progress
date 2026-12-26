/**
 * The full-account reconciliation the API ran after every mutation before it
 * was scoped to the affected tree. Kept verbatim as the oracle for the
 * differential test: run after a mutation, it must find nothing to change.
 */
import type { Prisma } from "@prisma/client"
import { deriveEffectiveGroups } from "@/lib/group-inheritance-model"
import { deriveInheritedLabelSources } from "@/lib/label-inheritance-model"
import { deriveProgressModel, type ProgressModel } from "@/lib/progress-model"
import { prisma } from "@/lib/prisma"

export async function reconcileUserGroupInheritance(userId: string): Promise<void> {
  const [tasks, habits] = await Promise.all([
    prisma.task.findMany({
      where: { userId },
      select: { id: true, parentId: true, groupId: true, directGroupId: true },
    }),
    prisma.habit.findMany({
      where: { userId },
      select: { id: true, parentTaskId: true, groupId: true, directGroupId: true },
    }),
  ]);
  const { taskGroups, habitGroups } = deriveEffectiveGroups(tasks, habits);
  const updates: Prisma.PrismaPromise<unknown>[] = tasks.flatMap((task) => {
    const effectiveGroup = taskGroups.get(task.id) || null;
    if (task.groupId === effectiveGroup) return [];
    return [prisma.task.update({ where: { id: task.id }, data: { groupId: effectiveGroup } })];
  });

  for (const habit of habits) {
    const effectiveGroup = habitGroups.get(habit.id) || null;
    if (habit.groupId === effectiveGroup) continue;
    updates.push(prisma.habit.update({ where: { id: habit.id }, data: { groupId: effectiveGroup } }));
  }

  if (updates.length > 0) await prisma.$transaction(updates);
}

export async function reconcileUserLabelInheritance(userId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const [tasks, habits] = await Promise.all([
      tx.task.findMany({
        where: { userId },
        select: {
          id: true,
          parentId: true,
          taskLabels: {
            where: { inheritedFromTaskId: null },
            select: { labelId: true },
          },
        },
      }),
      tx.habit.findMany({
        where: { userId },
        select: {
          id: true,
          parentTaskId: true,
          habitLabels: {
            where: { inheritedFromTaskId: null },
            select: { labelId: true },
          },
        },
      }),
    ]);

    const directTaskLabels = new Map(
      tasks.map((task) => [
        task.id,
        new Set(task.taskLabels.map((label) => label.labelId)),
      ])
    );
    const directHabitLabels = new Map(
      habits.map((habit) => [
        habit.id,
        new Set(habit.habitLabels.map((label) => label.labelId)),
      ])
    );
    const model = deriveInheritedLabelSources(
      tasks,
      habits,
      directTaskLabels,
      directHabitLabels
    );

    await tx.taskLabel.deleteMany({
      where: {
        inheritedFromTaskId: { not: null },
        task: { userId },
      },
    });
    await tx.habitLabel.deleteMany({
      where: {
        inheritedFromTaskId: { not: null },
        habit: { userId },
      },
    });

    const inheritedTaskLabels = tasks.flatMap((task) => (
      [...(model.taskSources.get(task.id) || new Map()).entries()].map(
        ([labelId, inheritedFromTaskId]) => ({
          taskId: task.id,
          labelId,
          inheritedFromTaskId,
        })
      )
    ));
    const inheritedHabitLabels = habits.flatMap((habit) => (
      [...(model.habitSources.get(habit.id) || new Map()).entries()].map(
        ([labelId, inheritedFromTaskId]) => ({
          habitId: habit.id,
          labelId,
          inheritedFromTaskId,
        })
      )
    ));

    if (inheritedTaskLabels.length > 0) {
      await tx.taskLabel.createMany({ data: inheritedTaskLabels, skipDuplicates: true });
    }
    if (inheritedHabitLabels.length > 0) {
      await tx.habitLabel.createMany({ data: inheritedHabitLabels, skipDuplicates: true });
    }
  });
}

type ProgressClient = Pick<Prisma.TransactionClient, "habit" | "task">

async function loadProgressModel(
  client: ProgressClient,
  userId: string
): Promise<ProgressModel> {
  const [tasks, habits] = await Promise.all([
    client.task.findMany({
      where: { userId },
      select: {
        id: true,
        parentId: true,
        importance: true,
        progress: true,
      },
    }),
    client.habit.findMany({
      where: { userId },
      select: {
        id: true,
        parentTaskId: true,
        importance: true,
        targetCount: true,
        currentCount: true,
        habitLogs: {
          select: {
            count: true,
          },
        },
      },
    }),
  ])

  return deriveProgressModel(tasks, habits)
}

export async function reconcileUserProgress(userId: string): Promise<ProgressModel> {
  return prisma.$transaction(async (tx) => {
    const model = await loadProgressModel(tx, userId)

    const habits = await tx.habit.findMany({
      where: { userId },
      select: {
        id: true,
        currentCount: true,
      },
    })

    for (const habit of habits) {
      const derived = model.habits.get(habit.id)
      if (!derived || derived.currentCount === habit.currentCount) continue
      await tx.habit.update({
        where: { id: habit.id },
        data: { currentCount: derived.currentCount },
      })
    }

    const tasks = await tx.task.findMany({
      where: { userId },
      select: {
        id: true,
        progress: true,
        total_weight: true,
        weighted_progress: true,
      },
    })

    for (const task of tasks) {
      const derived = model.tasks.get(task.id)
      if (!derived) continue

      const totalWeight = derived.isLeaf ? null : BigInt(derived.totalWeight)
      const weightedProgress = derived.isLeaf ? null : BigInt(derived.weightedProgress)
      const progressChanged = !derived.isLeaf && task.progress !== derived.progress
      if (
        !progressChanged &&
        task.total_weight === totalWeight &&
        task.weighted_progress === weightedProgress
      ) {
        continue
      }

      await tx.task.update({
        where: { id: task.id },
        data: {
          ...(progressChanged ? { progress: derived.progress } : {}),
          total_weight: totalWeight,
          weighted_progress: weightedProgress,
        },
      })
    }

    return model
  })
}
