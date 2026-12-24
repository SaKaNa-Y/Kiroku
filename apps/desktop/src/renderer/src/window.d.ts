import type { DesktopBridge } from '../../shared/bridge'

declare global {
  interface Window {
    readonly kiroku: DesktopBridge
  }
}
