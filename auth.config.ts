import type { NextAuthConfig } from "next-auth"
import GoogleProvider from "next-auth/providers/google"

// The product page and its recording (public/demo) are the only pages open without a session.
const PUBLIC_PATHS = new Set(["/about", "/demo/demo.webm", "/demo/demo.mp4", "/demo/poster.png"])

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.has(pathname)
}

// Shared provider and authorization callbacks; database session handling lives in lib/auth.ts.
export const authConfig = {
  providers: [
    GoogleProvider({
      clientId: process.env.GOOGLE_CLIENT_ID!,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
    }),
  ],
  pages: {
    signIn: "/auth/signin",
  },
  callbacks: {
    authorized({ auth, request: { nextUrl } }) {
      if (isPublicPath(nextUrl.pathname)) return true

      const isLoggedIn = !!auth?.user
      const isOnSignIn = nextUrl.pathname.startsWith("/auth/signin")

      if (isOnSignIn) {
        if (isLoggedIn) return Response.redirect(new URL("/", nextUrl))
        return true
      }

      return isLoggedIn
    },
  },
} satisfies NextAuthConfig
