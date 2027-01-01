import { available, limit, operation, text, unavailable } from '#runtime'
import { connection, progressArchive } from '#neon'

export const operations = {
  health: operation('Check the Progress read grant without contacting services.', {}, () =>
    connection() ? available({ sources: { progress: true } }) : unavailable('No sources configured')),
  progress_archive: operation('Find archived top-level goals in Progress.', { query: text().optional(), limit }, (a) => progressArchive(a.query, a.limit)),
}
