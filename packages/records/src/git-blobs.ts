import { gitOutputLimit, type recordsGit } from '#src/git-transaction'

function conflict(): never {
  throw new Error('conflict')
}

// Keep one request per path, even when several paths have identical contents.
export async function* readBlobs<T extends { oid: string }>(
  git: ReturnType<typeof recordsGit>,
  objects: readonly T[],
) {
  if (!objects.length) return
  const input = objects
    .map(({ oid }) => {
      if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(oid)) conflict()
      return oid + '\n'
    })
    .join('')
  const info = await git(['cat-file', '--batch-check'], input)
  const headers = info.toString('latin1').split('\n')
  if (headers.pop() !== '' || headers.length !== objects.length) conflict()

  // --batch repeats each header and adds a newline after each raw blob.
  let length = info.length + objects.length
  const sizes = objects.map(({ oid }, i) => {
    const size = Number(headers[i].split(' ')[2])
    if (!Number.isSafeInteger(size) || size < 0 || headers[i] !== oid + ' blob ' + size) conflict()
    length += size
    return size
  })
  if (length > gitOutputLimit) {
    for (const [i, object] of objects.entries()) {
      const data = await git(['cat-file', 'blob', object.oid])
      if (data.length !== sizes[i]) conflict()
      yield [object, data] as const
    }
    return
  }

  const batch = await git(['cat-file', '--batch'], input)
  if (batch.length !== length) conflict()
  let offset = 0
  for (const [i, object] of objects.entries()) {
    const header = headers[i] + '\n'
    const start = offset + header.length
    const end = start + sizes[i]
    if (batch.toString('latin1', offset, start) !== header || batch[end] !== 10) conflict()
    yield [object, batch.subarray(start, end)] as const
    offset = end + 1
  }
}
