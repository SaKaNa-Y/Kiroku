import type { SafeStorage } from 'electron'

export type TokenStorage = Pick<
  SafeStorage,
  'encryptStringAsync' | 'decryptStringAsync' | 'isAsyncEncryptionAvailable'
>

export async function protect(storage: TokenStorage | undefined, token: string) {
  if (!storage || !(await storage.isAsyncEncryptionAvailable()))
    throw new Error('Protected storage unavailable')
  const encrypted = await storage.encryptStringAsync(token)
  if (!encrypted.length) throw new Error('Encryption failed')
  return encrypted.toString('base64')
}

export async function unlock(storage: TokenStorage | undefined, ciphertext: string) {
  if (!storage || !(await storage.isAsyncEncryptionAvailable()))
    throw new Error('Protected storage unavailable')
  const { result, shouldReEncrypt } = await storage.decryptStringAsync(
    Buffer.from(ciphertext, 'base64'),
  )
  return {
    token: result,
    ciphertext: shouldReEncrypt ? await protect(storage, result) : ciphertext,
  }
}
