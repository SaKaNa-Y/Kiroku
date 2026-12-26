import type { Account } from '../../shared/accounts'

import { hour, nextVerification, type VerificationPlan } from '../../shared/verification'

type Options = {
  visible: boolean
  online: boolean
  verify: (account: Account, manual: boolean) => Promise<Account | undefined>
  exhausted: (value: boolean) => void
}

export class VerificationSchedule {
  private account?: Account
  private pending?: Promise<void>
  private timer?: ReturnType<typeof setTimeout>
  private due?: number
  private previous?: VerificationPlan
  private shown: boolean
  private connected: boolean

  constructor(private options: Options) {
    this.shown = options.visible
    this.connected = options.online
  }

  dispose() {
    clearTimeout(this.timer)
    this.account = undefined
    this.pending = undefined
    this.due = undefined
    this.previous = undefined
  }

  // Only external changes (restore, sign-in, replacement or removal) reset this schedule.
  set(account?: Account, startup = false, previous?: VerificationPlan) {
    this.dispose()
    this.options.exhausted(previous?.exhausted ?? false)
    this.previous = previous
    this.account = account
    if (account?.state !== 'connected') return
    this.due =
      previous?.due ??
      (startup && !account.sessionOnly ? Date.now() : (account.verifiedAt ?? Date.now()) + hour)
    this.plan()
  }

  visible(value: boolean) {
    this.shown = value
    this.plan()
  }

  online(value: boolean) {
    const recovered = value && !this.connected
    this.connected = value
    if (recovered && (this.account?.status === 'offline' || this.account?.status === 'unreachable'))
      this.due = Date.now()
    this.plan()
  }

  wake() {
    const account = this.account
    if (!account || this.previous?.retry) return
    if (
      account.state === 'locked' ||
      (account.state === 'connected' &&
        (!account.verifiedAt || Date.now() - account.verifiedAt > 15 * 60_000))
    ) {
      this.due = Date.now()
      this.plan()
    }
  }

  manual() {
    return this.check(true)
  }

  // Keep an absolute deadline while hidden. Showing a window only catches up on overdue work.
  private plan() {
    clearTimeout(this.timer)
    if (!this.shown || !this.connected || this.pending || this.due === undefined || !this.account)
      return
    const deadline = Math.max(this.due, this.account.retryAt ?? 0)
    const delay = deadline - Date.now()
    if (delay <= 0) void this.check(false)
    else this.timer = setTimeout(() => this.plan(), Math.min(delay, 2_147_483_647))
  }

  private async check(manual: boolean) {
    if (this.pending) return this.pending
    const account = this.account
    if (
      !account ||
      !this.connected ||
      (account.state !== 'connected' && account.state !== 'locked') ||
      (account.retryAt ?? 0) > Date.now()
    )
      return
    clearTimeout(this.timer)
    this.due = undefined
    const pending = this.options.verify(account, manual).then((latest) => {
      // Sign-out or replacement invalidates the old result, even for the same numeric user.
      if (this.pending !== pending) return
      this.pending = undefined
      this.account = latest
      this.due = undefined
      if (latest?.state !== 'connected') {
        this.previous = undefined
        this.options.exhausted(false)
        return
      }
      this.previous = nextVerification(latest, manual, this.previous)
      this.options.exhausted(this.previous.exhausted)
      if (latest.status !== 'offline') this.due = this.previous.due
      this.plan()
    })
    this.pending = pending
    return pending
  }
}
