import { join } from 'node:path'
import { expect, it } from 'vitest'
import { profilePath } from './profile'

it('keeps local builds and test overrides out of the packaged profile', () => {
  const base = '/profiles'
  const temp = '/temporary/test'
  expect(profilePath(base, false, true)).toBe(join(base, 'Kiroku Dev'))
  expect(profilePath(base, false, false)).toBe(join(base, 'Kiroku Preview'))
  expect(profilePath(base, false, false, temp)).toBe(temp)
  expect(profilePath(base, true, false, temp)).toBe(join(base, 'Kiroku'))
  expect(() => profilePath(base, false, true, '.')).toThrow('absolute path')
})
