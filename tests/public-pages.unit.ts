import assert from "node:assert/strict"
import test from "node:test"

import { authConfig, isPublicPath } from "../auth.config"

type AuthorizedInput = Parameters<typeof authConfig.callbacks.authorized>[0]

function authorize(pathname: string, signedIn: boolean) {
  const input = {
    auth: signedIn ? { user: { id: "user-1" }, expires: "2099-01-01T00:00:00.000Z" } : null,
    request: { nextUrl: new URL(pathname, "https://progress.example") },
  } as unknown as AuthorizedInput
  return authConfig.callbacks.authorized(input)
}

test("only the product page and its recording are public", () => {
  for (const path of ["/about", "/demo/demo.webm", "/demo/demo.mp4", "/demo/poster.png"]) {
    assert.equal(isPublicPath(path), true, path)
    assert.equal(authorize(path, false), true, path)
  }
  for (const path of ["/", "/tasks", "/habits", "/about/x", "/aboutx", "/demo/demo.gif", "/demo/", "/oauth/consent"]) {
    assert.equal(isPublicPath(path), false, path)
    assert.equal(authorize(path, false), false, path)
  }
})

test("signed-in behaviour of the root and sign-in page is unchanged", () => {
  assert.equal(authorize("/", true), true)
  assert.equal(authorize("/auth/signin", false), true)
  const redirect = authorize("/auth/signin", true)
  assert.ok(redirect instanceof Response)
  assert.equal(redirect.headers.get("location"), "https://progress.example/")
})
