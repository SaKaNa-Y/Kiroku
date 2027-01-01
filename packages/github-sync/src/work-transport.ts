// This capability belongs to a verified GitHub.com desktop account. Keep the
// public forge read-only. Status batching and its retry policy stay separate.
export interface WorkExchange {
  path: string
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: unknown
  etag?: string
  signal: AbortSignal
  mutation: boolean
  // The account checks permissions, cancellation and quota again after the
  // CLI hands back the credential. Only this handoff counts as dispatch.
  dispatch(): void
}

const routes: Record<WorkExchange['method'], RegExp> = {
  GET: /^\/(?:notifications(?:\/threads\/[1-9]\d*(?:\/subscription)?)?|repos\/[\w-]+\/[\w.-]+(?:\/[\w.~-]+)*)$/,
  POST: /^\/(?:graphql|repos\/[\w-]+\/[\w.-]+\/actions\/runs\/[1-9]\d*\/rerun-failed-jobs)$/,
  PUT: /^\/repos\/[\w-]+\/[\w.-]+\/pulls\/[1-9]\d*\/merge$/,
  PATCH: /^\/notifications\/threads\/[1-9]\d*$/,
  DELETE: /^\/notifications\/threads\/[1-9]\d*(?:\/subscription)?$/,
}

export function validBranchName(name: string) {
  return (
    name.length > 0 &&
    name.length <= 1024 &&
    !/[\p{Cc}\p{Cs}\p{Cf}\s~^:?#*\\[]/u.test(name) &&
    !name.includes('..') &&
    !name.includes('@{') &&
    !name.endsWith('.') &&
    name.split('/').every((part) => !!part && !part.startsWith('.') && !part.endsWith('.lock'))
  )
}

// GitHub accepts a branch with slashes or Unicode as one encoded parameter.
// Keep this exception confined to the two read-only branch policy endpoints.
function branchPolicy(path: string, search?: string) {
  const match = /^\/repos\/[\w-]+\/[\w.-]+\/(rules\/)?branches\/([^/]+)$/.exec(path)
  const encoded = match?.[2]
  if (!encoded) return false
  if (search && (!match[1] || !/^page=[1-9]\d*$/.test(search))) return false
  try {
    const name = decodeURIComponent(encoded)
    return encodeURIComponent(name) === encoded && validBranchName(name)
  } catch {
    return false
  }
}

// Never follow a 307/308 with a write or send an API credential to a signed
// storage URL. Only the desktop log reader may separately open a download.
export function exchange(token: string, request: WorkExchange) {
  const { method, signal, path, body, mutation, etag } = request
  const [endpoint, search] = path.split('?', 2)
  if (
    (!routes[method].test(endpoint) && !(method === 'GET' && branchPolicy(endpoint, search))) ||
    endpoint.split('/').some((part) => part === '.' || part === '..') ||
    (path.includes('?') &&
      (method !== 'GET' ||
        !search ||
        !/^[\w&=%+_.~-]+$/.test(search) ||
        path.indexOf('?') !== path.lastIndexOf('?'))) ||
    (method === 'GET' && body !== undefined) ||
    (method !== 'GET' && path !== '/graphql' && !mutation) ||
    (path === '/graphql' &&
      (!body ||
        typeof body !== 'object' ||
        !('query' in body) ||
        typeof body.query !== 'string' ||
        !(mutation ? /^\s*mutation\b/ : /^\s*query\b/).test(body.query)))
  )
    throw new TypeError('Unexpected GitHub request.')
  const headers = new Headers({
    authorization: 'Bearer ' + token,
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2026-03-10',
    'user-agent': 'Kiroku',
  })
  if (etag) headers.set('if-none-match', etag)
  if (body !== undefined) headers.set('content-type', 'application/json')
  const data = body === undefined ? undefined : JSON.stringify(body)
  signal.throwIfAborted()
  request.dispatch()
  return fetch('https://api.github.com' + path, {
    method,
    headers,
    body: data,
    redirect: 'manual',
    signal,
  })
}
