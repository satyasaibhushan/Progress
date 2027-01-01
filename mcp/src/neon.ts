import { neon } from '@neondatabase/serverless'
import { config, secret } from '#access'
import { available, record, unavailable, type Data } from '#runtime'

const source = 'progress'
type Value = string | number | null
type Query = [string, ...Value[]]
type Connection = { uri: string; owner: string }

export function connection(): Connection | undefined {
  const entry = record(config('neon.json', process.env.PROGRESS_NEON_CONFIG ?? process.env.KAIRA_NEON_CONFIG)?.[source])
  const uri = secret(entry?.uri)
  const owner = secret(entry?.owner)
  if (uri && owner && /^postgres(?:ql)?:\/\//.test(uri)) return { uri, owner }
}

type Run = (entry: Connection, queries: Query[]) => Promise<Data[][]>
const readOnly: Run = async ({ uri, owner }, queries) => {
  const sql = neon(uri, { fetchOptions: { signal: AbortSignal.timeout(15_000), redirect: 'error' } })
  return sql.transaction(queries.map(([query, ...values]) => sql.query(query, [owner, ...values])), { readOnly: true })
}

export async function read(
  queries: Query[],
  format: (rows: Data[][]) => Data,
  connect = connection,
  run = readOnly,
) {
  const entry = connect()
  if (!entry) return unavailable(source + ' is not configured')
  try {
    return available(format(await run(entry, queries)))
  } catch {
    return unavailable(source + ' read failed')
  }
}

export function progressArchive(search?: string, limit = 30) {
  return read([[`select t.id,t.title,t.description,t.importance,t.progress,t.deadline::text,t."archivedAt",g.name as "groupName"
    from tasks t left join groups g on t."groupId"=g.id and g."userId"=$1
    where t."userId"=$1 and t."archivedAt" is not null and t."parentId" is null
    and ($2::text is null or strpos(lower(concat_ws(' ',t.title,t.description)),lower($2))>0)
    order by t."archivedAt" desc,t.id limit $3`, search ?? null, limit]], ([tasks]) => ({ tasks }))
}
