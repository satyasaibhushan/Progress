import assert from "node:assert/strict"
import test from "node:test"
import nextConfig from "../next.config"

test("the consent page lets Allow return to the client's callback", async () => {
  const rules = await nextConfig.headers?.() ?? []
  const policy = rules
    .find((rule) => rule.source === "/oauth/:path*")
    ?.headers.find((header) => header.key === "Content-Security-Policy")
    ?.value ?? ""

  assert.ok(policy.includes("frame-ancestors 'none'"))
  assert.doesNotMatch(policy, /form-action/)
})
