import { github } from 'forges/web'
import type { GitHubTarget, TargetRef } from '#src/index'

function webHost(value: string) {
  if (typeof value !== 'string' || !/^[a-z0-9.-]+(:[0-9]+)?$/i.test(value)) return null
  return URL.parse('https://' + value)?.host
}

export function targetResolver(host = 'github.com') {
  const instance = webHost(host)
  if (!instance) {
    throw new TypeError('Expected a GitHub host.')
  }
  const web = github({
    baseUrl: instance === 'github.com' ? 'https://api.github.com' : `https://${instance}/api/v3`,
  })

  return (input: GitHubTarget): TargetRef | null => {
    let ref
    if (typeof input === 'string' || input instanceof URL) {
      if (!URL.canParse(String(input))) return null
      const url = new URL(input)
      if (url.origin !== web.webOrigin || url.username || url.password) return null
      ref = web.parseUrl(url)?.thread
    } else {
      ref = input
    }
    if (
      !ref?.repo ||
      ref.forge !== 'github' ||
      webHost(ref.instance) !== instance ||
      ref.repo.forge !== 'github' ||
      webHost(ref.repo.instance) !== instance ||
      (ref.kind !== 'pull_request' && ref.kind !== 'issue') ||
      typeof ref.number !== 'string' ||
      !/^[1-9][0-9]*$/.test(ref.number) ||
      !Number.isSafeInteger(Number(ref.number)) ||
      typeof ref.repo.owner !== 'string' ||
      typeof ref.repo.name !== 'string' ||
      !/^[a-z0-9_-]+$/i.test(ref.repo.owner) ||
      !/^[a-z0-9_.-]+$/i.test(ref.repo.name) ||
      ref.repo.name === '.' ||
      ref.repo.name === '..'
    )
      return null
    return {
      forge: 'github',
      instance,
      repo: {
        forge: 'github',
        instance,
        owner: ref.repo.owner.toLowerCase(),
        name: ref.repo.name.toLowerCase(),
      },
      kind: ref.kind,
      number: ref.number,
    }
  }
}
