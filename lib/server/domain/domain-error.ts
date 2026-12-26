/** An expected request failure; the HTTP layer sends `status` and `body` verbatim. */
export class DomainError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details: Record<string, unknown> = {}
  ) {
    super(message)
    this.name = "DomainError"
  }
}

export const invalid = (message: string, details?: Record<string, unknown>) =>
  new DomainError(400, message, details)

export const notFound = (message: string) => new DomainError(404, message)
