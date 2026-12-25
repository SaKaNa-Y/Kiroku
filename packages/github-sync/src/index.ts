// Importing the contract must not initialize a provider or start work.
import type {
  BaseOptions,
  ForgeRequestOptions,
  ForgeResponse,
  ForgeWarning,
  ResolvedThreadRef,
  Thread,
  ThreadRef,
} from 'forges'
import type { GitHubProvider } from 'forges/github'

export type GitHubTarget = string | URL | ThreadRef

export { createGitHubSync } from '#src/client'

export interface RequestProvider {
  /** Web host for this connection. Defaults to github.com. */
  readonly instance?: string
  request(
    method: string,
    path: string,
    options?: ForgeRequestOptions,
  ): Promise<ForgeResponse<unknown>>
}

export type SyncOptions =
  | { token: string; provider?: never }
  | { provider: RequestProvider; token?: never }

export type TargetRef = ResolvedThreadRef & { forge: 'github'; kind: 'pull_request' | 'issue' }

type Observation = Pick<Thread, 'title' | 'updatedAt' | 'closedAt'> & {
  url: string
  /** Time of the successful read, independent of the last GitHub edit. */
  checkedAt: Date
}

type PullData = Observation &
  Pick<Thread, 'isDraft' | 'mergedAt'> & { state: 'open' | 'closed' | 'merged' }
type IssueData = Observation & { state: 'open' | 'closed'; isDraft?: never; mergedAt?: never }
export type SyncData = PullData | IssueData

export type SyncError = ForgeWarning & {
  code:
    | 'invalid_target'
    | 'not_found'
    | 'forbidden'
    | 'unauthorized'
    | 'rate_limited'
    | 'network_error'
    | 'timeout'
    | 'provider_error'
  retryAt?: Date
}

export type TargetResult =
  | { ok: true; ref: TargetRef & { kind: 'pull_request' }; data: PullData }
  | { ok: true; ref: TargetRef & { kind: 'issue' }; data: IssueData }
  | { ok: false; ref: TargetRef | null; error: SyncError }

export type SyncResult = TargetResult & {
  /** Original input. Do not log user-supplied URLs without redaction. */
  input: GitHubTarget
}

export interface GitHubSync<Forge extends GitHubProvider | undefined = GitHubProvider | undefined> {
  readonly forge: Forge
  fetch(target: GitHubTarget, options?: BaseOptions): Promise<SyncResult>
  /** One result per input, in order. Cancellation rejects with the caller's reason. */
  fetch(targets: readonly GitHubTarget[], options?: BaseOptions): Promise<SyncResult[]>
}

/** A supplied forge keeps its own type. A request-only provider exposes no forge. */
export type ClientFor<Options extends SyncOptions> = Options extends { token: string }
  ? GitHubSync<GitHubProvider>
  : Options extends { provider: infer P extends GitHubProvider }
    ? GitHubSync<P>
    : GitHubSync<undefined>
