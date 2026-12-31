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

export {
  gh,
  githubCliEnvironment,
  isCredentialRejected,
  verificationFailure,
  verifyCliAccount,
  verifyTokenAccount,
} from '#src/gh'
export { repositoryVisibility } from '#src/visibility'
export { validBranchName } from '#src/work-transport'
export { readGitHubWork, isWorkThrottled } from '#src/work'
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

export type SyncOptions = (
  | { token: string; provider?: never }
  | { provider: RequestProvider; token?: never }
) & {
  /** Share fallback backoff across callers and return token rate limits without waiting. */
  backoffOnLimit?: boolean
  /** Mutable retry deadline in epoch milliseconds. Share only within one verified credential. */
  graphQLCooldown?: { until: number }
  onBudget?: (budget: { remaining: number; cost: number; resetAt: number }) => void
}

export type TargetRef = ResolvedThreadRef & { forge: 'github'; kind: 'pull_request' | 'issue' }

type Observation = Pick<Thread, 'title' | 'updatedAt' | 'closedAt'> & {
  url: string
  /** Missing visibility must never be treated as public. */
  visibility?: 'public' | 'private' | 'internal'
  /** Time of the successful read, independent of the last GitHub edit. */
  checkedAt: Date
}

type PullData = Observation &
  Pick<Thread, 'isDraft' | 'mergedAt'> & {
    state: 'open' | 'closed' | 'merged'
    mergeCommit?: string
  }
type IssueData = Observation & {
  state: 'open' | 'closed'
  isDraft?: never
  mergedAt?: never
  mergeCommit?: never
}
export type SyncData = PullData | IssueData

export type SyncError = ForgeWarning & {
  code:
    | 'invalid_target'
    | 'not_found'
    | 'forbidden'
    | 'unauthorized'
    | 'rate_limited'
    | 'budget_deferred'
    | 'network_error'
    | 'timeout'
    | 'provider_error'
  /** The denied GraphQL field, when GitHub identifies the repository or item. */
  scope?: 'repository' | 'target'
  retryAt?: Date
  /** CLI verification can use the REST core budget before a status query starts. */
  rateLimitResource?: 'core'
}

export type TargetResult =
  | { ok: true; ref: TargetRef & { kind: 'pull_request' }; data: PullData }
  | { ok: true; ref: TargetRef & { kind: 'issue' }; data: IssueData }
  | { ok: false; ref: TargetRef | null; error: SyncError }

export type SyncResult = TargetResult & {
  /** Original input. Do not log user-supplied URLs without redaction. */
  input: GitHubTarget
}

export type FetchOptions = BaseOptions & {
  /** Check a background allowance before each batch. Explicit reads can still share a lookup. */
  canDispatch?: () => boolean
}

export interface GitHubSync<Forge extends GitHubProvider | undefined = GitHubProvider | undefined> {
  readonly forge: Forge
  fetch(target: GitHubTarget, options?: FetchOptions): Promise<SyncResult>
  /** One result per input, in order. Cancellation rejects with the caller's reason. */
  fetch(targets: readonly GitHubTarget[], options?: FetchOptions): Promise<SyncResult[]>
}

// A provider typed as RequestProvider can still be a full GitHub client at runtime.
type ForgeFor<P> = P extends GitHubProvider
  ? P
  : GitHubProvider extends P
    ? GitHubProvider | undefined
    : undefined

export type ClientFor<Options extends SyncOptions> = Options extends { token: string }
  ? GitHubSync<GitHubProvider>
  : Options extends { provider: infer P }
    ? GitHubSync<ForgeFor<P>>
    : GitHubSync<undefined>
export { targetResolver, targetUrl } from '#src/targets'
