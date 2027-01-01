// The app's build checks this folder without its dependencies, so the part of the driver used here is declared.
declare module '@neondatabase/serverless' {
  type Statement = { readonly statement: unique symbol }
  type Sql = {
    query(text: string, values?: unknown[]): Statement
    transaction(statements: Statement[], options?: { readOnly?: boolean }): Promise<Record<string, unknown>[][]>
  }
  export function neon(uri: string, options?: { fetchOptions?: RequestInit }): Sql
}
