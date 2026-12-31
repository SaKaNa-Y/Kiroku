import { expect, it } from 'vitest'
import { latestComment } from './visible'

it('acknowledges only a visible issue comment with the same target, activity, and comment identity', () => {
  const target = 'https://github.com/demo/transit/pull/81'
  const commentUrl = 'https://api.github.com/repos/demo/transit/issues/comments/121'
  const updatedAt = '2026-06-03T11:15:00Z'
  const item = {
    id: '1',
    repo: 'demo/transit',
    number: 81,
    kind: 'PullRequest',
    title: 'Park',
    reason: 'mention',
    unread: true,
    done: false,
    target,
    updatedAt,
    commentUrl,
  }
  const comment = {
    id: 'IC_121',
    url: target + '#issuecomment-121',
    createdAt: updatedAt,
    author: 'sam',
    body: 'Add an overnight transfer.',
  }
  expect(latestComment(item, target, [comment])).toBe('IC_121')
  expect(latestComment(item, target + '0', [comment])).toBeUndefined()
  expect(
    latestComment({ ...item, commentUrl: commentUrl.replace('issues/', 'pulls/') }, target, [
      comment,
    ]),
  ).toBeUndefined()
  expect(latestComment({ ...item, commentUrl: undefined }, target, [comment])).toBeUndefined()
  for (const latest of [
    { ...comment, body: ' ' },
    { ...comment, url: target + '#issuecomment-120' },
    { ...comment, createdAt: '2026-06-03T11:15:02Z' },
  ])
    expect(latestComment(item, target, [comment, latest])).toBeUndefined()
})
