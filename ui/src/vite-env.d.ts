/// <reference types="vite/client" />


interface ImportMetaEnv {
  readonly VITE_DEMO_MODE?: string
  readonly VITE_OPENALICE_DEV_RELAY?: string
  readonly VITE_OPENALICE_DEV_BACKEND_PORT?: string
  readonly VITE_OPENALICE_ONBOARDING_TEST?: string
  readonly VITE_OPENALICE_CREDENTIAL_TEST_MODE?: string
  readonly VITE_OPENALICE_ONBOARDING_AI_BASE_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

interface Window {
  /**
   * Electron preload bridge. Undefined in browser/dev/Docker surfaces, where
   * the app keeps using HTTP + WebSocket. Keep this declaration narrow and in
   * sync with apps/desktop/src/preload.ts; never expose raw ipcRenderer.
   */
  readonly openAlice?: {
    readonly desktopConnection?: {
      status(): Promise<{
        schemaVersion: 1
        generation: number
        target: { machine: string; machineName?: string; project: string; projectName?: string } | null
        switching: boolean
      }>
      fleet(): Promise<{ machines: Array<{
        key: string
        displayName: string
        connection: string
        projects: Array<{ key: string; id: string; displayName: string; available: boolean; runtime: { class: string; state: string; webEndpoint: string | null } }>
        issue: { message: string } | null
      }> }>
      connect(machine: string, project: string): Promise<unknown>
      startupTarget(): Promise<{ target: { machine: string; project: string } | null; error: string | null }>
      controlProject(input: { machine: string; project: string; action: 'create' | 'start'; home?: string }): Promise<void>
      returnIntegrated(): Promise<void>
    }
    readonly desktopMachine?: {
      plan(input: { mode: 'add' | 'upgrade'; sshTarget?: string; label?: string; sshPort?: number; identityFile?: string; machineKey?: string; projectKey?: string }): Promise<unknown>
      apply(id: string): Promise<unknown>
      abandon(): Promise<void>
      operation(): Promise<unknown>
    }
    readonly companion?: {
      readonly activity?: {
        getSignals(): Promise<import('../../apps/desktop/src/activity-projection').AgentActivitySignal[]>
        onSignals(callback: (input: import('../../apps/desktop/src/activity-projection').AgentActivitySignal[]) => void): () => void
        getPreferences(): Promise<import('../../apps/desktop/src/activity-policy').ActivityPreferences>
        updatePreferences(input: Partial<import('../../apps/desktop/src/activity-policy').ActivityPreferences>): Promise<import('../../apps/desktop/src/activity-policy').ActivityPreferences>
        resetPreferences(): Promise<import('../../apps/desktop/src/activity-policy').ActivityPreferences>
        onPreferences(callback: (input: import('../../apps/desktop/src/activity-policy').ActivityPreferences) => void): () => void
        onDisplay(callback: (input: import('../../apps/desktop/src/activity-controller').ActivityDisplay) => void): () => void
        onOpen(callback: (context: string) => void): () => void
        open(displayId: string): Promise<boolean>
        dismiss(displayId: string): Promise<boolean>
      }
      getSound(): Promise<PetSoundSettings>
      updateSound(settings: Partial<PetSoundSettings>): Promise<PetSoundSettings>
      resetSound(): Promise<PetSoundSettings>
      onSound(callback: (settings: PetSoundSettings) => void): () => void
      getVisible(): Promise<boolean>
      toggle(): Promise<boolean>
      onVisibility(callback: (visible: boolean) => void): () => void
    }
    readonly windowChrome?: {
      readonly platform: string
      setTheme?(theme: { color: string; symbolColor: string }): Promise<void>
      onFullScreenChange?(callback: (fullScreen: boolean) => void): () => void
    }
    readonly runtime?: {
      info(): Promise<{
        mode: 'electron-dev' | 'electron-packaged'
        transport: 'electron-ipc'
        ports: { web: number | null; mcp: number | null; uta: number | null }
        userDataHome: string
        appHome: string
        aliceProject: {
          id: string
          key: string
          displayName: string
          home: string
          appRoot: string | null
        }
      }>
    }
    readonly keyboard?: {
      getInputSourceId(): Promise<string | null>
    }
    readonly dataHome?: {
      getStatus(): Promise<OpenAliceDataHomeStatus>
      chooseAndRestart(): Promise<OpenAliceDataHomeActionResult>
      useRecentAndRestart(path: string): Promise<OpenAliceDataHomeActionResult>
      setAskOnStartup(enabled: boolean): Promise<OpenAliceDataHomeStatus>
      openCurrent(): Promise<string>
    }
    readonly clientUpdates?: {
      abandon(): Promise<void>
      operation(): Promise<import('@traderalice/update-lifecycle').UpdateOperation | null>
      review(selection: { client: boolean; backend: boolean; projectUnits: string[] }): Promise<import('@traderalice/update-lifecycle').UpdatePlan>
      approve(plan: import('@traderalice/update-lifecycle').UpdatePlan, fingerprint: string): Promise<import('@traderalice/update-lifecycle').UpdateOperation>
      resume(): Promise<unknown>
      status(): Promise<import('@traderalice/update-lifecycle').ClientUpdateSnapshot>
      check(): Promise<import('@traderalice/update-lifecycle').ClientUpdateSnapshot>
      activate(): Promise<void>
      savePreferences(input: import('@traderalice/update-lifecycle').ClientUpdatePreferences): Promise<import('@traderalice/update-lifecycle').ClientUpdateSnapshot>
    }
    readonly updater?: {
      getStatus(): Promise<import('@traderalice/update-lifecycle').NativeUpdaterStatus | null>
      onStatus(cb: (status: import('@traderalice/update-lifecycle').NativeUpdaterStatus) => void): () => void
      openRelease(version?: string): Promise<unknown>
    }
    readonly hotBundle?: {
      getStatus(): Promise<import('@traderalice/update-lifecycle').HotBundleStatus>
      check(channel?: 'stable' | 'beta'): Promise<import('@traderalice/update-lifecycle').HotBundleStatus>
      apply(): Promise<import('@traderalice/update-lifecycle').HotBundleStatus>
      onStatus(cb: (status: import('@traderalice/update-lifecycle').HotBundleStatus) => void): () => void
    }
    readonly workspace?: {
      listFiles(input: { id: string; path: string }): Promise<{
        path: string
        entries: ReadonlyArray<{
          name: string
          kind: 'file' | 'dir' | 'symlink' | 'other'
          sizeBytes: number | null
          mtime: string
        }>
      }>
      readFile(input: { id: string; path: string }): Promise<
        | { kind: 'ok'; content: string }
        | { kind: 'workspace_missing' }
        | { kind: 'file_missing' }
        | { kind: 'too_large'; sizeBytes: number }
        | { kind: 'invalid_path' }
        | { kind: 'error'; message: string }
      >
    }
    readonly pty?: {
      connect(input: {
        sessionId: string
        cols: number
        rows: number
        since?: number
        controllerId?: string
        controllerKind?: string
        takeover?: boolean
      }): string
      send(connectionId: string, data: Uint8Array): void
      resize(connectionId: string, cols: number, rows: number): void
      control(connectionId: string, data: string): void
      close(connectionId: string): void
      onMessage(
        connectionId: string,
        cb: (msg: { type: 'data' | 'control'; data: unknown }) => void,
      ): () => void
      onClose(
        connectionId: string,
        cb: (msg: { code: number; reason: string }) => void,
      ): () => void
    }
  }
}

interface OpenAliceDataHomeStatus {
  readonly currentHome: string
  readonly defaultHome: string
  readonly source: 'default' | 'desktop-preference' | 'environment'
  readonly recentHomes: readonly string[]
  readonly askOnStartup: boolean
  readonly selectionLocked: boolean
  readonly selectionLock: 'openalice-home-env' | 'workspace-root-env' | null
}

interface PetSoundSettings {
  enabled: boolean
  volume: number
  source: { name: string; dataUrl: string } | null
}

interface OpenAliceDataHomeActionResult {
  readonly outcome: 'cancelled' | 'restarting' | 'unchanged' | 'locked'
  readonly status: OpenAliceDataHomeStatus
}
