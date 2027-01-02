import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchJson } from '../api/client'
import { syncWorkspaceAliceHarness, type SkillProjectionRequest } from '../components/workspace/api'

export interface SkillProjection {
  injectedVersion?: string | null
  injectedAt?: string | null
  name: string
  enabled: boolean
  installed: boolean
  canonicalPresent: boolean
  mirrorDiverged: boolean
  customized: boolean
  sourceChanged: boolean
  files: {
    path: string
    currentPreview?: string | null
    sourcePreview?: string | null
    differs: boolean
    truncated: boolean
    unverified: boolean
  }[]
}

export interface InjectionWorkspace {
  projections?: SkillProjection[]
  id: string
  name: string
  template: string
  appliedVersion?: string | null
  availableVersion?: string
  error?: string
}

export interface ProjectInjection {
  commands: Record<string, Record<string, string[]>>
  version: string
  skills: { name: string; files: { path: string; content: string }[] }[]
  workspaces: InjectionWorkspace[]
}

export function injectionStatus(row: InjectionWorkspace) {
  if (row.error) return 'error'
  const projections = row.projections ?? []
  const needsSync = projections.some(
    (p) => (p.enabled && (!p.canonicalPresent || p.files.some((f) => f.differs))) || (!p.enabled && p.installed) || p.mirrorDiverged,
  )
  if (needsSync) return 'update'
  if (row.availableVersion && row.appliedVersion !== row.availableVersion) return 'record'
  return 'current'
}

export function useProjectInjection() {
  const [data, setData] = useState<ProjectInjection | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [results, setResults] = useState<Record<string, string>>({})
  const alive = useRef(true)
  const updating = useRef(false)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const refresh = useCallback(() => setRevision((v) => v + 1), [])

  useEffect(() => {
    const controller = new AbortController()
    setError(null)
    void fetchJson<ProjectInjection>('/api/workspaces/alice-harness/catalog', { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) setData(value)
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError((err as Error).message)
      })
    return () => controller.abort()
  }, [revision])

  const syncWorkspace = async (workspaceId: string, projection?: SkillProjectionRequest) => {
    if (updating.current) return
    updating.current = true
    setBusy(true)
    try {
      await syncWorkspaceAliceHarness(workspaceId, projection)
      if (alive.current) {
        setResults((old) => ({ ...old, [workspaceId]: 'ok' }))
      }
    } catch (err) {
      if (alive.current) {
        setResults((old) => ({ ...old, [workspaceId]: (err as Error).message }))
      }
    } finally {
      updating.current = false
      if (alive.current) {
        setBusy(false)
        refresh()
      }
    }
  }

  const updateReady = async () => {
    if (updating.current || !data || error) return
    updating.current = true
    setBusy(true)
    setResults({})
    try {
      for (const row of data.workspaces) {
        if (!alive.current) break
        if (!['update', 'record'].includes(injectionStatus(row))) continue
        let result = 'ok'
        try {
          await syncWorkspaceAliceHarness(row.id)
        } catch (err) {
          result = (err as Error).message
        }
        if (alive.current) setResults((old) => ({ ...old, [row.id]: result }))
      }
    } finally {
      updating.current = false
      if (alive.current) {
        setBusy(false)
        refresh()
      }
    }
  }

  return { data, error, refresh, busy, results, updateReady, syncWorkspace }
}

export function useSkillProjection(workspaceId: string, skill: string, enabled: boolean) {
  const [data, setData] = useState<SkillProjection | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    setData(null)
    setError(null)
    if (!enabled) return
    const controller = new AbortController()
    void fetchJson<SkillProjection>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/alice-harness/skills/${encodeURIComponent(skill)}`,
      { signal: controller.signal },
    )
      .then((value) => {
        if (!controller.signal.aborted) setData(value)
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError((err as Error).message)
      })
    return () => controller.abort()
  }, [workspaceId, skill, enabled])
  return { data, error }
}
