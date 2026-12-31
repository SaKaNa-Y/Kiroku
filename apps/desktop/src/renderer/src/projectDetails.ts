import type { CollectionView } from '../../shared/bridge'

type Project = CollectionView['projects'][number]

function repositoryKey(address: string) {
  // Only fold GitHub clone aliases. Other hosts may use significant ports or suffixes.
  const github =
    /^(?:https:\/\/github\.com(?::0*443)?\/|ssh:\/\/git@github\.com\/|git@github\.com:)([^/]+\/[^/]+)\/?$/i.exec(
      address,
    )
  return github ? github[1].toLowerCase().replace(/\.git$/, '') : address
}

export function nameKey(value: string) {
  return value.trim().replace(/\s+/g, ' ').normalize().toLowerCase()
}

export function projectDetails(projects: Project[]) {
  const groups = new Map<string, Project[]>()
  const details = new Map<string, string>()
  for (const project of projects) {
    const name = nameKey(project.label)
    const group = groups.get(name) ?? []
    group.push(project)
    groups.set(name, group)
  }
  // Filtering must not change the distinguishing detail of a matching project.
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const addresses = new Set(
      group.map(({ repositoryUrl }) => repositoryUrl && repositoryKey(repositoryUrl)),
    )
    const distinct = !addresses.has(undefined) && addresses.size === group.length
    for (const item of group)
      details.set(item.projectId, distinct ? item.repositoryUrl! : item.path)
  }
  return details
}
