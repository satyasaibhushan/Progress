// Creates the fictional demo user and a database session for it, so the local demo can be driven without
// Google sign-in. Uses the app's Prisma client and schema: nothing in the app's auth path changes.
//   node --env-file=.env scripts/demo/setup.mjs     prints DEMO_SESSION_TOKEN for scripts/demo/seed.mjs and capture.mjs
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const token = randomBytes(24).toString("base64url");
const expires = new Date(Date.now() + 30 * 86400000);
try {
  const user = await prisma.user.upsert({
    where: { email: "maya.iyer@example.com" },
    update: {},
    create: { email: "maya.iyer@example.com", name: "Maya Iyer", timezone: "Asia/Kolkata", emailVerified: new Date() },
  });
  await prisma.session.deleteMany({ where: { userId: user.id } });
  await prisma.session.create({ data: { sessionToken: token, userId: user.id, expires } });
  console.log(`DEMO_SESSION_TOKEN=${token}`);
} finally {
  await prisma.$disconnect();
}
