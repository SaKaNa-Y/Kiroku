import { expect, it } from 'vitest'
import { resolveLanguage } from './language'

it.each([
  [['zh_CN', 'en'], 'en', 'zh-Hans'],
  [['zh-HK', 'en-GB', 'zh-CN'], 'zh-CN', 'en'],
  [['zh-TW'], 'en', 'en'],
  [['zh-Hant-CN'], 'en', 'en'],
  [['ja-JP', 'zh-SG'], 'en', 'zh-Hans'],
  [['bad tag', 'zh-Hans-TW'], 'en', 'zh-Hans'],
  [['fr'], 'zh-CN', 'zh-Hans'],
  [[], 'bad tag', 'en'],
] as const)('resolves %j with locale %s to %s', (preferences, locale, expected) => {
  expect(resolveLanguage([...preferences], locale)).toBe(expected)
})
