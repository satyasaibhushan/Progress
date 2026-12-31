-- Set on every task of an archived tree, so any row says whether it is archived.
ALTER TABLE "tasks" ADD COLUMN "archivedAt" TIMESTAMP(3);
