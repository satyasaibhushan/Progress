# progress-mcp

Find archived top-level goals in Progress. The Postgres transaction is read-only and owner-scoped.

Run `node src/cli.ts --help` for commands, `node src/cli.ts --json health` for availability, or `node src/mcp.ts` for the read-only stdio MCP server. Pass JSON arguments on stdin with `--input -`.

Grants are owner-only files in `~/.config/progress/`. A file that is not there is looked up in `~/.config/kaira/`, where older grants live.

Reads use the `progress` entry (`uri`, `owner`) of `neon.json`, or the file named by `PROGRESS_NEON_CONFIG`.

Modules import each other as `#name`, and `src/neon-serverless.d.ts` declares the database driver, because the root `tsconfig.json` checks these files during the app's build, without these dependencies.

Install with `npm ci`, check with `npm run typecheck` and `npm test`. Test mode (`MCP_TEST=1`) disables live access.
