import { ipcMain, nativeTheme, type BrowserWindow, type BrowserWindowConstructorOptions } from 'electron'

export const DESKTOP_TITLEBAR_HEIGHT = 36

export function windowChromeOptions(platform = process.platform): BrowserWindowConstructorOptions {
  if (platform === 'darwin') return { titleBarStyle: 'hidden', trafficLightPosition: { x: 16, y: 12 } }
  if (platform !== 'win32') return {}
  return {
    minWidth: 400,
    minHeight: 320,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      height: DESKTOP_TITLEBAR_HEIGHT,
      color: nativeTheme.shouldUseDarkColors ? '#181818' : '#faf9f6',
      symbolColor: nativeTheme.shouldUseDarkColors ? '#eeeeee' : '#252629',
    },
  }
}

/** Color-only bridge: window operations and caption hit testing stay native. */
export function configureWindowChrome(win: BrowserWindow, platform = process.platform): void {
  if (platform === 'darwin') {
    const emitFullScreen = (fullScreen: boolean) => {
      if (!win.isDestroyed?.()) {
        win.webContents?.send?.('openalice:window-chrome:fullscreen', fullScreen)
      }
    }
    win.on?.('enter-full-screen', () => emitFullScreen(true))
    win.on?.('leave-full-screen', () => emitFullScreen(false))
    win.webContents?.on?.('did-finish-load', () => {
      if (typeof win.isFullScreen === 'function') emitFullScreen(win.isFullScreen())
    })
    return
  }
  if (platform !== 'win32') return
  const channel = 'openalice:window-chrome:theme'
  ipcMain.handle(channel, (event, input: unknown) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return
    if (!event.senderFrame?.url.startsWith('app://openalice/')) return
    if (!input || typeof input !== 'object') return
    const { color, symbolColor } = input as Record<string, unknown>
    const hex = /^#[0-9a-f]{6}$/i
    if (typeof color !== 'string' || !hex.test(color) || typeof symbolColor !== 'string' || !hex.test(symbolColor)) return
    if (!win.isDestroyed()) win.setTitleBarOverlay({ color, symbolColor, height: DESKTOP_TITLEBAR_HEIGHT })
  })
  win.once('closed', () => ipcMain.removeHandler(channel))
}
