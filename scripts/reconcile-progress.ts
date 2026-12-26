import { prisma } from "../lib/prisma";
import { reconcileAccount } from "../lib/server/domain/hierarchy-reconcile";

async function main() {
  const users = await prisma.user.findMany({ select: { id: true } });

  for (const user of users) {
    await reconcileAccount(user.id, ["groups", "schedules", "labels", "progress"]);
  }

  console.log(`Reconciled progress for ${users.length} user${users.length === 1 ? "" : "s"}.`);
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
