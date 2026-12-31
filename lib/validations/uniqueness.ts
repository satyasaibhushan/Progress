import { prisma } from "@/lib/prisma";
import { ValidationError } from "@/lib/errors";
import { LIVE_HABIT, LIVE_TASK } from "@/lib/server/domain/archive";
import type { Prisma } from "@prisma/client";

/** Pass the transaction client when the check guards a write in that transaction. */
type Client = Pick<Prisma.TransactionClient, "group" | "habit" | "task">;

/**
 * Validates that a group name is unique for the user
 */
export async function validateUniqueGroupName(
	userId: string,
	name: string,
	excludeId?: string,
	client: Client = prisma
) {
	const existing = await client.group.findFirst({
		where: {
			userId,
			name: { equals: name, mode: "insensitive" },
			...(excludeId && { id: { not: excludeId } }),
		},
	});

	if (existing) {
		throw new ValidationError("A group with this name already exists");
	}
}

/**
 * Validates that a habit title is unique for the user, archived habits aside
 */
export async function validateUniqueHabitTitle(
	userId: string,
	title: string,
	excludeId?: string,
	client: Client = prisma
) {
	const existing = await client.habit.findFirst({
		where: {
			userId,
			title: { equals: title, mode: "insensitive" },
			...LIVE_HABIT,
			...(excludeId && { id: { not: excludeId } }),
		},
	});

	if (existing) {
		throw new ValidationError("A habit with this title already exists");
	}
}

/**
 * Validates that a task title is unique within the same parent level. An archived
 * top-level task does not hold its title, so a goal can be started afresh.
 */
export async function validateUniqueTaskTitle(
	userId: string,
	title: string,
	parentId: string | null,
	excludeId?: string,
	client: Client = prisma
) {
	const existing = await client.task.findFirst({
		where: {
			userId,
			title: { equals: title, mode: "insensitive" },
			parentId,
			...(parentId === null && LIVE_TASK),
			...(excludeId && { id: { not: excludeId } }),
		},
	});

	if (existing) {
		throw new ValidationError("A task with this title already exists at this level");
	}
}
