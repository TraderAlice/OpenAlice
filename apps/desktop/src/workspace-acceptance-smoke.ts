import type { BrowserWindow } from 'electron'

export interface WorkspaceAcceptanceReceipt {
  readonly schemaVersion: 1
  readonly mode: 'packaged-electron'
  readonly workspaceType: 'chat'
  readonly runtime: 'pi'
  readonly transport: 'electron-pty+tool-socket'
  readonly workspaceId: string
  readonly durationMs: number
  readonly error?: string
  readonly checks: {
    readonly updateLifecycle: boolean
    readonly workspaceCreated: boolean
    readonly gitReady: boolean
    readonly cliEnvironmentInjected: boolean
    readonly allCliManifestsLoaded: boolean
    readonly shellCliRoundTrip: boolean
    readonly scheduledIssueDispatched: boolean
    readonly scheduledIssueAutoCompleted: boolean
    readonly managedPiAssistantReply: boolean
    readonly managedPiStructuredOutput: boolean
    readonly managedPiDiagnosticCompaction: boolean
    readonly managedPiCliSideEffect: boolean
    readonly cleanupComplete: boolean
  }
}

const ACCEPTANCE_MARKER = 'OPENALICE_PACKAGED_WORKSPACE_CLI_ACCEPTANCE'
const SHELL_ISSUE_ID = 'openalice-shell-cli-contract'
const SCHEDULED_ISSUE_ID = 'openalice-scheduled-agent-acceptance'
const AGENT_ISSUE_ID = 'openalice-agent-cli-acceptance'
const ASSISTANT_TEXT = 'OpenAlice Workspace CLI acceptance completed.'

/**
 * Execute the release acceptance path through the same sandboxed renderer,
 * preload PTY bridge, app:// API transport, Workspace environment composer,
 * managed Pi adapter, and CLI gateway used by the product.
 */
export async function runRendererWorkspaceAcceptanceSmoke(
  win: BrowserWindow,
  aiBaseUrl: string,
): Promise<WorkspaceAcceptanceReceipt> {
  const serializedBaseUrl = JSON.stringify(aiBaseUrl)
  return win.webContents.executeJavaScript(`(async () => {
    const startedAt = Date.now()
    const bridge = window.openAlice?.pty
    if (!bridge) throw new Error('window.openAlice.pty missing')
    const aiBaseUrl = ${serializedBaseUrl}
    const shellIssueId = '${SHELL_ISSUE_ID}'
    const scheduledIssueId = '${SCHEDULED_ISSUE_ID}'
    const agentIssueId = '${AGENT_ISSUE_ID}'
    const shellMarker = '__OPENALICE_WORKSPACE_CLI_CONTRACT_OK__'
    const shellFailureMarker = '__OPENALICE_WORKSPACE_CLI_STEP_FAILED__'
    const checks = {
      updateLifecycle: false,
      workspaceCreated: false,
      gitReady: false,
      cliEnvironmentInjected: false,
      allCliManifestsLoaded: false,
      shellCliRoundTrip: false,
      scheduledIssueDispatched: false,
      scheduledIssueAutoCompleted: false,
      managedPiAssistantReply: false,
      managedPiStructuredOutput: false,
      managedPiDiagnosticCompaction: false,
      managedPiCliSideEffect: false,
      cleanupComplete: false,
    }
    const json = async (res) => {
      const text = await res.text()
      let body = null
      try { body = text ? JSON.parse(text) : null } catch { body = text }
      if (!res.ok) throw new Error(res.status + ' ' + text)
      return body
    }
    const issueExists = (snapshot, workspaceId, issueId) => {
      const owner = snapshot?.workspaces?.find((row) => row.wsId === workspaceId)
      return Boolean(owner?.issues?.some((issue) => issue.id === issueId))
    }
    const fetchIssueDetail = async (workspaceId, issueId) => {
      const res = await fetch(
        '/api/issues/' + encodeURIComponent(workspaceId) + '/' + encodeURIComponent(issueId),
      )
      // Atomic issue status rewrites can briefly return 404 between unlink/rename ticks.
      if (res.status === 404) return null
      return json(res)
    }
    const waitForScheduledRun = async (workspaceId, issueId) => {
      const deadline = Date.now() + 120000
      while (Date.now() < deadline) {
        const detail = await fetchIssueDetail(workspaceId, issueId)
        const record = detail?.runs?.[0]
        if (record && record.status !== 'running') return { record, detail }
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      throw new Error('scheduled managed Pi Automation run timed out: ' + issueId)
    }
    const waitForIssueStatus = async (workspaceId, issueId, status) => {
      const deadline = Date.now() + 10000
      while (Date.now() < deadline) {
        const detail = await fetchIssueDetail(workspaceId, issueId)
        if (detail?.issue?.status === status) return detail
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      throw new Error('scheduled Issue did not reach status ' + status + ': ' + issueId)
    }
    const decode = (value) => {
      if (typeof value === 'string') return value
      if (value instanceof Uint8Array) return new TextDecoder().decode(value)
      if (value?.buffer instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(value.buffer))
      return String(value ?? '')
    }
    const runShellContract = async (workspaceId, sessionId) => {
      let connectionId = ''
      let output = ''
      let attachedResolve
      let attachedReject
      let shellReadyResolve
      let shellReadyReject
      let helperReadyResolve
      let helperReadyReject
      let markerResolve
      let markerReject
      let scheduledResolve
      let scheduledReject
      let scheduledTimer = null
      let scheduledPending = false
      const attached = new Promise((resolve, reject) => {
        attachedResolve = resolve
        attachedReject = reject
      })
      const shellReady = new Promise((resolve, reject) => {
        shellReadyResolve = resolve
        shellReadyReject = reject
      })
      const helperReady = new Promise((resolve, reject) => {
        helperReadyResolve = resolve
        helperReadyReject = reject
      })
      const marker = new Promise((resolve, reject) => {
        markerResolve = resolve
        markerReject = reject
      })
      const scheduledCreated = new Promise((resolve, reject) => {
        scheduledResolve = resolve
        scheduledReject = reject
      })
      const attachedTimer = setTimeout(() => attachedReject(new Error('PTY attached timeout')), 10000)
      let shellReadyTimer = null
      let helperReadyTimer = null
      let markerTimer = null
      connectionId = bridge.connect({ sessionId, cols: 120, rows: 32 })
      const offMessage = bridge.onMessage(connectionId, (msg) => {
        if (msg.type === 'control') {
          try {
            const control = JSON.parse(decode(msg.data))
            if (control.type === 'attached') {
              clearTimeout(attachedTimer)
              attachedResolve(control)
            }
          } catch {
            // Non-JSON terminal control frames are not part of this contract.
          }
          return
        }
        output += decode(msg.data)
        if (output.includes('__OPENALICE_SHELL_READY__')) {
          if (shellReadyTimer) clearTimeout(shellReadyTimer)
          shellReadyResolve(output)
        }
        if (output.includes('__OPENALICE_STEP_HELPER_READY__')) {
          if (helperReadyTimer) clearTimeout(helperReadyTimer)
          helperReadyResolve(output)
        }
        if (output.includes('__OPENALICE_CLI_ENV_OK__')) checks.cliEnvironmentInjected = true
        if (output.includes('__OPENALICE_CLI_MANIFESTS_OK__')) checks.allCliManifestsLoaded = true
        if (output.includes('__OPENALICE_GIT_OK__')) checks.gitReady = true
        if (output.includes(shellFailureMarker)) {
          clearTimeout(markerTimer)
          markerReject(new Error('Workspace CLI contract step failed: ' + output.slice(-4000)))
        }
        if (output.includes(shellMarker)) {
          if (markerTimer) clearTimeout(markerTimer)
          markerResolve(output)
        }
        if (output.includes('__OPENALICE_SCHEDULED_ISSUE_OK__')) {
          if (scheduledTimer) clearTimeout(scheduledTimer)
          scheduledResolve(output)
        }
      })
      const offClose = bridge.onClose(connectionId, (event) => {
        const error = new Error('PTY closed before Workspace CLI contract completed: ' + event.code + ' ' + event.reason)
        attachedReject(error)
        shellReadyReject(error)
        helperReadyReject(error)
        markerReject(error)
        if (scheduledPending) scheduledReject(error)
      })
      try {
        await attached
        const shellQuote = (value) => "'" + String(value).replaceAll("'", "'\\\"'\\\"'") + "'"
        const stepHelper = 'oa_step() { oa_label="$1"; shift; oa_output=$("$@" 2>&1); oa_status=$?; if test "$oa_status" -ne 0; then printf "__OPENALICE_WORKSPACE_%s_FAILED__ %s %s\\\\n%s\\\\n" "CLI_STEP" "$oa_label" "$oa_status" "$oa_output"; return "$oa_status"; fi; }'
        const command = [
          'test "$AQ_WS_ID" = "' + workspaceId + '"',
          'test -n "$OPENALICE_TOOL_URL"',
          'test -n "$OPENALICE_TOOL_SOCKET"',
          'command -v alice >/dev/null',
          'command -v alice-workspace >/dev/null',
          'command -v traderhub >/dev/null',
          'command -v alice-uta >/dev/null',
          "printf '__OPENALICE_%s_OK__\\\\n' 'CLI_ENV'",
          // Capture a failing command's stderr and report it through stdout.
          // Electron's Windows GUI binary can otherwise make a child stderr
          // failure look like a silent PTY timeout.
          'oa_step alice-manifest env OPENALICE_CLI_DEBUG=1 alice --help',
          'oa_step alice-workspace-manifest alice-workspace --help',
          'oa_step traderhub-manifest traderhub --help',
          'oa_step alice-uta-manifest alice-uta --help',
          "printf '__OPENALICE_%s_OK__\\\\n' 'CLI_MANIFESTS'",
          'git rev-parse --is-inside-work-tree | grep -qx true',
          "printf '__OPENALICE_%s_OK__\\\\n' 'GIT'",
          'alice-workspace issue create --id ' + shellIssueId + ' --title "OpenAlice shell CLI contract" >/dev/null',
          'alice-workspace issue show --id ' + shellIssueId + ' >/dev/null',
          // Split the sentinel so terminal command echo cannot satisfy it.
          "printf '__OPENALICE_%s_OK__\\\\n' 'WORKSPACE_CLI_CONTRACT'",
        ].join(' && ')
        // PTY attachment means the bridge is connected, not that the login
        // shell has drawn its prompt or can safely consume multiple writes.
        // Advance one acknowledged line at a time so a slow Intel runner (or
        // ConPTY) cannot splice the helper and contract into one command.
        shellReadyTimer = setTimeout(
          () => shellReadyReject(new Error('Workspace shell-ready timeout: ' + output.slice(-4000))),
          10000,
        )
        const shellProbe = new TextEncoder().encode(
          "printf '__OPENALICE_%s_READY__\\\\n' 'SHELL'\\r",
        )
        // A quiet terminal is not a reliable readiness signal: ConPTY may keep
        // emitting prompt-control bytes after the login shell is usable. This
        // probe has no side effects, so use its marker as the readiness signal
        // and retry until the shell acknowledges it. ConPTY can lose the first
        // typed byte during startup.
        while (!output.includes('__OPENALICE_SHELL_READY__')) {
          bridge.send(connectionId, shellProbe)
          await Promise.race([
            shellReady,
            new Promise((resolve) => setTimeout(resolve, 500)),
          ])
        }
        await shellReady
        helperReadyTimer = setTimeout(
          () => helperReadyReject(new Error('Workspace CLI helper-ready timeout: ' + output.slice(-4000))),
          10000,
        )
        bridge.send(connectionId, new TextEncoder().encode(
          stepHelper + "; printf '__OPENALICE_%s_READY__\\\\n' 'STEP_HELPER'\\r",
        ))
        await helperReady
        markerTimer = setTimeout(
          () => markerReject(new Error('Workspace CLI contract timeout: ' + output.slice(-4000))),
          20000,
        )
        bridge.send(connectionId, new TextEncoder().encode(command + '\\r'))
        await marker
        const scheduledAt = new Date(Date.now() + 1500).toISOString()
        const schedule = JSON.stringify({ kind: 'at', at: scheduledAt })
        const scheduledWhat =
          '${ACCEPTANCE_MARKER}: preserve these literal characters & | < > ^ % ! "quoted" 中文, ' +
          'execute the requested Workspace CLI acceptance action, then report completion.'
        const scheduledCommand = [
          'alice-workspace issue create --id ' + scheduledIssueId +
            ' --title "OpenAlice scheduled agent acceptance"' +
            ' --assignee @new-each-run --agent pi --when ' + shellQuote(schedule) +
            ' --what ' + shellQuote(scheduledWhat) + ' >/dev/null',
          "printf '__OPENALICE_%s_OK__\\\\n' 'SCHEDULED_ISSUE'",
        ].join(' && ')
        scheduledTimer = setTimeout(
          () => scheduledReject(new Error('Scheduled Issue CLI creation timeout: ' + output.slice(-4000))),
          20000,
        )
        scheduledPending = true
        bridge.send(connectionId, new TextEncoder().encode(scheduledCommand + '\\r'))
        await scheduledCreated
        scheduledPending = false
        checks.shellCliRoundTrip = true
      } finally {
        scheduledPending = false
        clearTimeout(attachedTimer)
        clearTimeout(markerTimer)
        if (scheduledTimer) clearTimeout(scheduledTimer)
        offMessage()
        offClose()
        if (connectionId) bridge.close(connectionId)
      }
    }

    const tag = 'acceptance-' + Date.now().toString(36)
    let workspaceId = ''
    let shellSessionId = ''
    let failure = null
    try {
      const created = await json(await fetch('/api/workspaces', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tag, template: 'chat' }),
      }))
      workspaceId = created.workspace.id
      if (created.workspace.activationState !== 'active') {
        await json(await fetch('/api/workspaces/' + encodeURIComponent(workspaceId) + '/activate', {
          method: 'POST',
        }))
      }
      checks.workspaceCreated = true
      const inventory = await json(await fetch('/api/updates/inventory?force=1'))
      if (!inventory.units.some(unit => unit.id === 'alice-harness:' + workspaceId)) throw new Error('Shared update inventory omitted injected Skills')
      await window.openAlice.clientUpdates.activate()
      const deadline = Date.now() + 15000
      let receipt
      do {
        receipt = await window.openAlice.clientUpdates.operation()
        if (receipt?.phase === 'succeeded') break
        await new Promise(resolve => setTimeout(resolve, 200))
      } while (Date.now() < deadline)
      if (receipt?.phase !== 'succeeded' || !receipt.completed['desktop:reconnect']) throw new Error('Packaged native handoff did not verify required readiness: ' + JSON.stringify(receipt))
      checks.updateLifecycle = true

      await json(await fetch('/api/workspaces/' + encodeURIComponent(workspaceId) + '/agent-config/pi', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          baseUrl: aiBaseUrl,
          apiKey: 'oa_test_ok',
          model: 'openalice-workspace-acceptance',
          wireShape: 'openai-chat',
        }),
      }))

      const spawned = await json(await fetch('/api/workspaces/' + encodeURIComponent(workspaceId) + '/sessions/spawn', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ agent: 'shell' }),
      }))
      shellSessionId = spawned.sessionId
      await runShellContract(workspaceId, shellSessionId)

      const shellIssues = await json(await fetch('/api/issues'))
      if (!issueExists(shellIssues, workspaceId, shellIssueId)) {
        throw new Error('shell CLI issue side effect was not visible through /api/issues')
      }
      if (!issueExists(shellIssues, workspaceId, scheduledIssueId)) {
        throw new Error('scheduled Issue was not visible through /api/issues')
      }

      const scheduledRun = await waitForScheduledRun(workspaceId, scheduledIssueId)
      const headlessRecord = scheduledRun.record
      if (
        headlessRecord.issueId !== scheduledIssueId ||
        headlessRecord.processStarted !== true
      ) {
        throw new Error('scheduled Issue did not produce a process-backed run: ' + JSON.stringify(headlessRecord))
      }
      checks.scheduledIssueDispatched = true
      const headlessOutput = await json(await fetch('/api/headless/' + encodeURIComponent(headlessRecord.taskId) + '/output'))
      if (headlessRecord.status !== 'done' || headlessRecord.killed || headlessRecord.exitCode !== 0) {
        throw new Error('managed Pi headless run failed: ' + JSON.stringify({
          status: headlessRecord.status,
          exitCode: headlessRecord.exitCode,
          killed: headlessRecord.killed,
          error: headlessRecord.error,
          stderr: headlessOutput.stderr,
        }))
      }
      if (headlessOutput.structured?.assistantText?.trim() !== '${ASSISTANT_TEXT}') {
        throw new Error('managed Pi assistant reply was not decoded: ' + JSON.stringify(headlessOutput.structured?.assistantText))
      }
      checks.managedPiAssistantReply = true
      if (
        headlessOutput.structured?.schemaVersion !== 1 ||
        typeof headlessOutput.structured?.metrics?.toolCalls !== 'number' ||
        headlessOutput.structured.metrics.toolCalls < 1 ||
        !headlessOutput.structured?.blocks?.some((block) => block?.type === 'tool' && block?.status === 'completed')
      ) {
        throw new Error('managed Pi structured output was not decoded: ' + JSON.stringify(headlessOutput.structured))
      }
      checks.managedPiStructuredOutput = true
      const diagnosticText = headlessOutput.stdout?.text || ''
      if (
        diagnosticText.includes('"type":"message_update"') ||
        diagnosticText.includes('"type":"tool_execution_update"')
      ) {
        throw new Error('managed Pi diagnostic log retained transient updates')
      }
      checks.managedPiDiagnosticCompaction = true
      await waitForIssueStatus(workspaceId, scheduledIssueId, 'done')
      checks.scheduledIssueAutoCompleted = true

      const agentIssues = await json(await fetch('/api/issues'))
      if (!issueExists(agentIssues, workspaceId, agentIssueId)) {
        throw new Error('managed Pi CLI issue side effect was not visible through /api/issues')
      }
      checks.managedPiCliSideEffect = true
    } catch (err) {
      failure = err
    } finally {
      if (workspaceId && shellSessionId) {
        await fetch('/api/workspaces/' + encodeURIComponent(workspaceId) + '/sessions/' + encodeURIComponent(shellSessionId) + '/pause', {
          method: 'POST',
        }).catch(() => {})
      }
      if (workspaceId) {
        const deleted = await fetch('/api/workspaces/' + encodeURIComponent(workspaceId), { method: 'DELETE' }).catch(() => null)
        checks.cleanupComplete = Boolean(deleted?.ok)
      }
    }
    return {
      schemaVersion: 1,
      mode: 'packaged-electron',
      workspaceType: 'chat',
      runtime: 'pi',
      transport: 'electron-pty+tool-socket',
      workspaceId,
      durationMs: Date.now() - startedAt,
      ...(failure ? { error: failure.message || String(failure) } : {}),
      checks,
    }
  })()`, true) as Promise<WorkspaceAcceptanceReceipt>
}
