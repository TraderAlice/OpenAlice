#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build as tsupBuild } from 'tsup'
import {
  CURRENT_SHELL_API_VERSION,
  isVersion,
  releaseChannelMatchesVersion,
} from '@traderalice/update-lifecycle'
import {
  computeNativeShellFingerprint,
  createDeterministicTarGz,
  extractTarGzSafe,
  generateBundleSigningKeyPair,
  HotBundleStore,
  resolveTrustedBundlePublicKeys,
  sha256Hex,
  signBundleManifest,
  verifySignedBundleManifest,
} from '@traderalice/update-lifecycle/node'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '..', '..')

function parseFlags(argv) {
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (!token.startsWith('--')) continue
    const key = token.slice(2)
    const next = argv[i + 1]
    if (!next || next.startsWith('--')) {
      flags[key] = 'true'
    } else {
      flags[key] = next
      i++
    }
  }
  return flags
}

function collectDirectoryEntries(baseDir, relPrefix, predicate = () => true) {
  const fullRoot = join(baseDir, ...relPrefix.split('/'))
  if (!existsSync(fullRoot)) {
    throw new Error(`Required hot-bundle directory is missing: ${relPrefix}`)
  }
  const entries = []
  const stack = [fullRoot]
  while (stack.length > 0) {
    const current = stack.pop()
    for (const item of readdirSync(current, { withFileTypes: true })) {
      if (item.name === 'node_modules' || item.name === '.DS_Store') continue
      const full = join(current, item.name)
      const relPosix = relative(baseDir, full).split(sep).join('/')
      if (item.isDirectory()) {
        stack.push(full)
      } else if (item.isFile() && predicate(relPosix)) {
        const st = statSync(full)
        entries.push({
          path: relPosix,
          data: readFileSync(full),
          mode: (st.mode & 0o111) !== 0 ? 0o755 : 0o644,
        })
      }
    }
  }
  return entries
}

function assertNoUnexpectedBareImports(bundleCode) {
  const allowedExternals = new Set([
    'node-pty',
    'dugite',
    'bufferutil',
    'utf-8-validate',
  ])
  const importRegex = /(?:^|\n)\s*import\s+(?:[^'"]+?\s+from\s+)?['"]([^'"]+)['"]/g
  const unexpected = []
  let match
  while ((match = importRegex.exec(bundleCode)) !== null) {
    const spec = match[1]
    if (isBuiltin(spec) || spec.startsWith('node:') || spec.startsWith('./') || spec.startsWith('../')) continue
    if (!allowedExternals.has(spec)) {
      unexpected.push(spec)
    }
  }
  if (unexpected.length > 0) {
    throw new Error(
      `dist/bundle-main.mjs contains unexpected unbundled bare ESM imports: ${[...new Set(unexpected)].join(', ')}`,
    )
  }
}

function resolveSigningCredentials(flags) {
  const keyId =
    flags['key-id']?.trim() ||
    process.env.OPENALICE_BUNDLE_KEY_ID?.trim() ||
    'openalice-2027-01'
  let privateKeyPem = ''
  if (flags['private-key-file']) {
    privateKeyPem = readFileSync(resolve(flags['private-key-file']), 'utf8').trim()
  } else if (process.env.OPENALICE_BUNDLE_SIGNING_PRIVATE_KEY?.trim()) {
    privateKeyPem = process.env.OPENALICE_BUNDLE_SIGNING_PRIVATE_KEY.trim()
  }
  return { keyId, privateKeyPem }
}

function resolveVerificationKeys(flags) {
  if (flags['public-key-file']) {
    const pem = readFileSync(resolve(flags['public-key-file']), 'utf8').trim()
    const keyId =
      flags['key-id']?.trim() ||
      process.env.OPENALICE_BUNDLE_KEY_ID?.trim() ||
      'openalice-2027-01'
    return { [keyId]: pem }
  }
  return resolveTrustedBundlePublicKeys()
}

async function runKeygen(flags) {
  const keyId = flags['key-id']?.trim() || 'openalice-2027-01'
  const pair = generateBundleSigningKeyPair(keyId)
  if (flags['out-private']) {
    const privPath = resolve(flags['out-private'])
    await mkdir(dirname(privPath), { recursive: true })
    await writeFile(privPath, pair.privateKeyPem, { mode: 0o600 })
  }
  if (flags['out-public']) {
    const pubPath = resolve(flags['out-public'])
    await mkdir(dirname(pubPath), { recursive: true })
    await writeFile(pubPath, pair.publicKeyPem, { mode: 0o644 })
  }
  if (flags.json === 'true') {
    process.stdout.write(
      JSON.stringify(
        {
          keyId: pair.keyId,
          publicKeyPem: pair.publicKeyPem,
          ...(flags['out-private']
            ? { privateKeyFile: resolve(flags['out-private']) }
            : { privateKeyPem: pair.privateKeyPem }),
        },
        null,
        2,
      ) + '\n',
    )
    return
  }
  process.stdout.write(`Generated Ed25519 Hot-Bundle Keypair (${pair.keyId})\n\n`)
  process.stdout.write(`Public Key (commit into TRUSTED_BUNDLE_PUBLIC_KEYS in packages/update-lifecycle/src/hot-bundle-node.ts):\n`)
  process.stdout.write(`${pair.publicKeyPem}\n`)
  if (flags['out-private']) {
    process.stdout.write(`Private Key written with mode 0600 to: ${resolve(flags['out-private'])}\n`)
  } else {
    process.stdout.write(`Private Key (store ONLY in GitHub Secret OPENALICE_BUNDLE_SIGNING_PRIVATE_KEY — NEVER commit):\n`)
    process.stdout.write(`${pair.privateKeyPem}\n`)
  }
}

function computeFingerprintForGitRef(gitRef) {
  const tempRoot = mkdtempSync(join(tmpdir(), 'openalice-shell-fp-ref-'))
  try {
    const pathsToArchive = [
      'apps/desktop',
      'build',
      'packages/cli/bin/openalice-bun.ts',
      'packages/cli/src/bun-standalone.mjs',
      'scripts/cli/build-bun-release.ts',
      'scripts/desktop/desktop-after-pack.mjs',
      'scripts/desktop/vendor-managed-runtime.mjs',
      'package.json',
      'packages/update-lifecycle/src/hot-bundle.ts',
    ]
    // Filter to paths that exist in `gitRef` so older tags predating hot-bundle.ts still archive cleanly.
    const existingInRef = pathsToArchive.filter(rel => {
      try {
        execFileSync('git', ['cat-file', '-e', `${gitRef}:${rel}`], {
          cwd: REPO_ROOT,
          stdio: 'ignore',
        })
        return true
      } catch {
        return false
      }
    })
    if (existingInRef.length > 0) {
      const tarBytes = execFileSync('git', ['archive', '--format=tar', gitRef, '--', ...existingInRef], {
        cwd: REPO_ROOT,
        maxBuffer: 64 * 1024 * 1024,
      })
      execFileSync('tar', ['-xf', '-', '-C', tempRoot], {
        input: tarBytes,
      })
    }
    const base = computeNativeShellFingerprint(tempRoot)
    // Check if shellApiVersion differed in gitRef's hot-bundle.ts
    const refHotBundlePath = join(tempRoot, 'packages/update-lifecycle/src/hot-bundle.ts')
    if (existsSync(refHotBundlePath)) {
      const text = readFileSync(refHotBundlePath, 'utf8')
      const m = /export\s+const\s+CURRENT_SHELL_API_VERSION\s*=\s*(\d+)/.exec(text)
      if (m && Number(m[1]) !== CURRENT_SHELL_API_VERSION) {
        return {
          ...base,
          shellApiVersion: Number(m[1]),
          fingerprint: `abi-changed-${m[1]}-to-${CURRENT_SHELL_API_VERSION}`,
        }
      }
    }
    return base
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

async function runFingerprint(flags) {
  const current = computeNativeShellFingerprint(REPO_ROOT)
  let comparison = null
  if (flags.compare) {
    const ref = flags.compare.trim()
    const baseline = computeFingerprintForGitRef(ref)
    const changedKeys = []
    const allKeys = new Set([...Object.keys(current.inputs), ...Object.keys(baseline.inputs)])
    for (const key of [...allKeys].sort()) {
      if (current.inputs[key] !== baseline.inputs[key]) {
        changedKeys.push(key)
      }
    }
    comparison = {
      compareRef: ref,
      baselineFingerprint: baseline.fingerprint,
      nativeShellChanged: current.fingerprint !== baseline.fingerprint,
      changedInputs: changedKeys,
    }
  }
  const payload = {
    fingerprint: current.fingerprint,
    shellApiVersion: current.shellApiVersion,
    inputCount: Object.keys(current.inputs).length,
    ...(comparison ?? {}),
  }
  process.stdout.write(JSON.stringify(payload, null, 2) + '\n')
}

async function buildUniversalAliceBundle(tempDistDir) {
  await tsupBuild({
    entry: { 'bundle-main': join(REPO_ROOT, 'src/main.ts') },
    format: ['esm'],
    platform: 'node',
    target: 'node22',
    outDir: tempDistDir,
    splitting: false,
    sourcemap: false,
    clean: false,
    dts: false,
    silent: true,
    noExternal: [/.*/],
    external: ['node-pty', 'dugite', 'bufferutil', 'utf-8-validate'],
    outExtension: () => ({ js: '.mjs' }),
    banner: {
      js: [
        "import { createRequire as __openaliceCreateRequire } from 'node:module';",
        "import { fileURLToPath as __openaliceFileURLToPath } from 'node:url';",
        "import { dirname as __openaliceDirname } from 'node:path';",
        'globalThis.require ??= __openaliceCreateRequire(import.meta.url);',
        'globalThis.__filename ??= __openaliceFileURLToPath(import.meta.url);',
        'globalThis.__dirname ??= __openaliceDirname(globalThis.__filename);',
      ].join(' '),
    },
    esbuildOptions(options) {
      options.conditions = ['openalice-source', 'node', 'import', ...(options.conditions ?? [])]
      options.logOverride = {
        ...(options.logOverride ?? {}),
        'empty-import-meta': 'silent',
      }
    },
  })
  const outPath = join(tempDistDir, 'bundle-main.mjs')
  if (!existsSync(outPath)) {
    throw new Error('tsup did not produce dist/bundle-main.mjs')
  }
  const code = readFileSync(outPath, 'utf8')
  assertNoUnexpectedBareImports(code)
  return readFileSync(outPath)
}

async function runBuild(flags) {
  const outDir = resolve(flags['out-dir'] || join(REPO_ROOT, 'dist/hot-bundle'))
  const rootPkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'))
  const version = (flags.version || rootPkg.version || '').trim()
  const channel = (flags.channel || (version.includes('-beta') ? 'beta' : 'stable')).trim()
  if (channel !== 'stable' && channel !== 'beta') {
    throw new Error(`--channel must be 'stable' or 'beta' (got ${channel})`)
  }
  if (!releaseChannelMatchesVersion(channel, version)) {
    throw new Error(`Version '${version}' does not match channel '${channel}'`)
  }
  const minShellVersion = (flags['min-shell-version'] || rootPkg.version || version).trim()
  if (!isVersion(minShellVersion)) {
    throw new Error(`Invalid --min-shell-version: ${minShellVersion}`)
  }
  const commit = (
    flags.commit ||
    execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' })
  ).trim()

  // Verify pre-built UI & Connector outputs exist
  for (const requiredRel of [
    'ui/dist/index.html',
    'services/connector/dist/connector.cjs',
    'services/connector/package.json',
    'src/workspaces/cli/bin/openalice-cli.cjs',
  ]) {
    if (!existsSync(join(REPO_ROOT, ...requiredRel.split('/')))) {
      throw new Error(
        `Missing required build input '${requiredRel}'. Run 'pnpm build:server' before 'release:bundle:build'.`,
      )
    }
  }

  const tempWork = mkdtempSync(join(tmpdir(), 'openalice-bundle-build-'))
  try {
    const bundleMainBytes = await buildUniversalAliceBundle(tempWork)
    const stampedPkg = {
      name: rootPkg.name,
      version,
      description: rootPkg.description,
      type: rootPkg.type,
      license: rootPkg.license,
      engines: rootPkg.engines,
    }

    const notTestOrMap = relPosix =>
      !relPosix.endsWith('.map') &&
      !relPosix.endsWith('.d.ts') &&
      !relPosix.endsWith('.spec.ts') &&
      !relPosix.endsWith('.spec.tsx') &&
      !relPosix.endsWith('.test.ts') &&
      !relPosix.endsWith('.test.tsx')

    const tarEntries = [
      {
        path: 'package.json',
        data: Buffer.from(JSON.stringify(stampedPkg, null, 2) + '\n', 'utf8'),
        mode: 0o644,
      },
      {
        path: 'dist/bundle-main.mjs',
        data: bundleMainBytes,
        mode: 0o644,
      },
      {
        path: 'services/connector/dist/connector.cjs',
        data: readFileSync(join(REPO_ROOT, 'services/connector/dist/connector.cjs')),
        mode: 0o644,
      },
      {
        path: 'services/connector/package.json',
        data: readFileSync(join(REPO_ROOT, 'services/connector/package.json')),
        mode: 0o644,
      },
      ...collectDirectoryEntries(REPO_ROOT, 'ui/dist', rel => !rel.endsWith('.map')),
      ...collectDirectoryEntries(REPO_ROOT, 'default', notTestOrMap),
      ...collectDirectoryEntries(REPO_ROOT, 'templates', notTestOrMap),
      ...collectDirectoryEntries(REPO_ROOT, 'src/workspaces/cli', notTestOrMap),
    ]

    const archiveBytes = createDeterministicTarGz(tarEntries)
    const archiveSha256 = sha256Hex(archiveBytes)
    const archiveFile = `openalice-bundle-${version}-${commit.slice(0, 12)}.tar.gz`
    const shellFp = computeNativeShellFingerprint(REPO_ROOT)
    const archiveBaseUrl = flags['archive-base-url']?.trim()?.replace(/\/+$/, '')

    const unsignedManifest = {
      schemaVersion: 1,
      version,
      channel,
      commit,
      builtAt: flags['built-at']?.trim() || new Date().toISOString(),
      shellApiVersion: CURRENT_SHELL_API_VERSION,
      minShellVersion,
      nativeShellFingerprint: shellFp.fingerprint,
      archiveFile,
      ...(archiveBaseUrl ? { archiveUrl: `${archiveBaseUrl}/${archiveFile}` } : {}),
      archiveSha256,
      archiveSize: archiveBytes.byteLength,
      releaseNotesUrl:
        flags['release-notes-url']?.trim() ||
        `https://github.com/TraderAlice/OpenAlice/releases/tag/v${version}`,
    }

    await mkdir(outDir, { recursive: true })
    const archiveOutPath = join(outDir, archiveFile)
    await writeFile(archiveOutPath, archiveBytes)
    await writeFile(`${archiveOutPath}.sha256`, `${archiveSha256}  ${archiveFile}\n`, 'utf8')

    const { keyId, privateKeyPem } = resolveSigningCredentials(flags)
    let manifestPath
    if (privateKeyPem) {
      const signed = signBundleManifest(unsignedManifest, { keyId, privateKeyPem })
      manifestPath = join(outDir, 'manifest.json')
      await writeFile(manifestPath, JSON.stringify(signed, null, 2) + '\n', 'utf8')
    } else if (flags['allow-unsigned'] === 'true') {
      manifestPath = join(outDir, 'unsigned-manifest.json')
      await writeFile(manifestPath, JSON.stringify(unsignedManifest, null, 2) + '\n', 'utf8')
    } else {
      throw new Error(
        'Missing Ed25519 signing private key (set OPENALICE_BUNDLE_SIGNING_PRIVATE_KEY or pass --private-key-file, or pass --allow-unsigned for local inspection)',
      )
    }

    process.stdout.write(
      JSON.stringify(
        {
          ok: true,
          version,
          channel,
          commit,
          shellApiVersion: CURRENT_SHELL_API_VERSION,
          minShellVersion,
          nativeShellFingerprint: shellFp.fingerprint,
          archiveFile,
          archivePath: archiveOutPath,
          archiveSize: archiveBytes.byteLength,
          archiveSha256,
          manifestPath,
          signed: Boolean(privateKeyPem),
          ...(privateKeyPem ? { keyId } : {}),
        },
        null,
        2,
      ) + '\n',
    )
  } finally {
    rmSync(tempWork, { recursive: true, force: true })
  }
}

async function runVerify(flags) {
  if (!flags.manifest || !flags.archive) {
    throw new Error('Usage: bundle-tool.mjs verify --manifest <path> --archive <path>')
  }
  const manifestRaw = JSON.parse(await readFile(resolve(flags.manifest), 'utf8'))
  const archiveBytes = new Uint8Array(await readFile(resolve(flags.archive)))
  const trustedKeys = resolveVerificationKeys(flags)

  const verified = verifySignedBundleManifest(manifestRaw, trustedKeys)
  if (!verified.ok) {
    throw new Error(`Signature verification failed: ${verified.reason}`)
  }
  const manifest = verified.manifest
  if (archiveBytes.byteLength !== manifest.archiveSize) {
    throw new Error(
      `Archive byte size mismatch: expected ${manifest.archiveSize}, got ${archiveBytes.byteLength}`,
    )
  }
  const actualSha = sha256Hex(archiveBytes)
  if (actualSha !== manifest.archiveSha256.toLowerCase()) {
    throw new Error(
      `Archive SHA-256 mismatch: expected ${manifest.archiveSha256}, got ${actualSha}`,
    )
  }

  // Exercise real HotBundleStore staging + boot selection in an ephemeral sandbox
  const sandbox = mkdtempSync(join(tmpdir(), 'openalice-bundle-verify-'))
  try {
    const store = new HotBundleStore(sandbox)
    await store.stageArchive({
      manifest,
      archiveBytes,
      host: {
        currentVersion: '0.0.1',
        currentChannel: manifest.channel,
        shellVersion: manifest.minShellVersion,
        shellApiVersion: manifest.shellApiVersion,
      },
      requestedChannel: manifest.channel,
      trustedPublicKeys: trustedKeys,
    })
    const booted = await store.selectBootBundle({
      shellVersion: manifest.minShellVersion,
      shellApiVersion: manifest.shellApiVersion,
      trustedPublicKeys: trustedKeys,
    })
    if (!booted || booted.version !== manifest.version) {
      throw new Error('HotBundleStore failed to select verified bundle for boot')
    }
    process.stdout.write(
      JSON.stringify(
        {
          ok: true,
          version: manifest.version,
          channel: manifest.channel,
          keyId: manifest.signature.keyId,
          archiveSha256: actualSha,
          archiveSize: archiveBytes.byteLength,
        },
        null,
        2,
      ) + '\n',
    )
  } finally {
    await rm(sandbox, { recursive: true, force: true })
  }
}

async function readJsonFromPathOrUrl(source) {
  if (/^https?:\/\//i.test(source)) {
    const res = await fetch(source, { headers: { Accept: 'application/json' } })
    if (!res.ok) throw new Error(`Failed to fetch ${source} (HTTP ${res.status})`)
    return res.json()
  }
  return JSON.parse(await readFile(resolve(source), 'utf8'))
}

async function runPromote(flags) {
  const sourceManifestInput = flags['source-manifest']
  const sourceArchivePath = flags.archive
  const targetVersion = flags.version?.trim()
  const targetChannel = (flags.channel || 'stable').trim()
  const outDir = resolve(flags['out-dir'] || join(REPO_ROOT, 'dist/hot-bundle-promoted'))

  if (!sourceManifestInput || !sourceArchivePath || !targetVersion) {
    throw new Error(
      'Usage: bundle-tool.mjs promote --source-manifest <path-or-url> --archive <path> --version <stable-ver> --out-dir <dir>',
    )
  }
  if (targetChannel !== 'stable' && targetChannel !== 'beta') {
    throw new Error(`Invalid target channel: ${targetChannel}`)
  }
  if (!releaseChannelMatchesVersion(targetChannel, targetVersion)) {
    throw new Error(`Target version '${targetVersion}' does not match channel '${targetChannel}'`)
  }

  const trustedKeys = resolveVerificationKeys(flags)
  const rawSourceManifest = await readJsonFromPathOrUrl(sourceManifestInput)
  const verifiedSource = verifySignedBundleManifest(rawSourceManifest, trustedKeys)
  if (!verifiedSource.ok) {
    throw new Error(`Source manifest signature invalid: ${verifiedSource.reason}`)
  }
  const sourceManifest = verifiedSource.manifest
  const sourceBytes = new Uint8Array(await readFile(resolve(sourceArchivePath)))
  if (sourceBytes.byteLength !== sourceManifest.archiveSize) {
    throw new Error('Source archive byte size does not match signed source manifest')
  }
  if (sha256Hex(sourceBytes) !== sourceManifest.archiveSha256.toLowerCase()) {
    throw new Error('Source archive SHA-256 does not match signed source manifest')
  }

  const { keyId, privateKeyPem } = resolveSigningCredentials(flags)
  if (!privateKeyPem) {
    throw new Error(
      'Promote requires OPENALICE_BUNDLE_SIGNING_PRIVATE_KEY or --private-key-file to sign the promoted manifest',
    )
  }

  // Zero-rebuild promotion: unpack verified Beta payload, restamp ONLY package.json version,
  // preserving 100% of compiled JS/UI/Connector/template bytes bit-for-bit, then repack & sign.
  const tempExtract = mkdtempSync(join(tmpdir(), 'openalice-bundle-promote-'))
  try {
    const extractedRelPaths = await extractTarGzSafe(sourceBytes, tempExtract)
    const pkgPath = join(tempExtract, 'package.json')
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
    pkg.version = targetVersion
    writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8')

    const entries = extractedRelPaths.map(relPosix => {
      const full = join(tempExtract, ...relPosix.split('/'))
      const st = statSync(full)
      return {
        path: relPosix,
        data: readFileSync(full),
        mode: (st.mode & 0o111) !== 0 ? 0o755 : 0o644,
      }
    })

    const promotedBytes = createDeterministicTarGz(entries)
    const promotedSha = sha256Hex(promotedBytes)
    const promotedFile = `openalice-bundle-${targetVersion}-${sourceManifest.commit.slice(0, 12)}.tar.gz`
    const archiveBaseUrl = flags['archive-base-url']?.trim()?.replace(/\/+$/, '')

    const promotedUnsigned = {
      schemaVersion: 1,
      version: targetVersion,
      channel: targetChannel,
      commit: sourceManifest.commit,
      builtAt: flags['built-at']?.trim() || new Date().toISOString(),
      shellApiVersion: sourceManifest.shellApiVersion,
      minShellVersion: sourceManifest.minShellVersion,
      ...(sourceManifest.nativeShellFingerprint
        ? { nativeShellFingerprint: sourceManifest.nativeShellFingerprint }
        : {}),
      archiveFile: promotedFile,
      ...(archiveBaseUrl ? { archiveUrl: `${archiveBaseUrl}/${promotedFile}` } : {}),
      archiveSha256: promotedSha,
      archiveSize: promotedBytes.byteLength,
      releaseNotesUrl:
        flags['release-notes-url']?.trim() ||
        `https://github.com/TraderAlice/OpenAlice/releases/tag/v${targetVersion}`,
    }

    const signedPromoted = signBundleManifest(promotedUnsigned, { keyId, privateKeyPem })
    await mkdir(outDir, { recursive: true })
    const archiveOutPath = join(outDir, promotedFile)
    const manifestOutPath = join(outDir, 'manifest.json')
    await writeFile(archiveOutPath, promotedBytes)
    await writeFile(`${archiveOutPath}.sha256`, `${promotedSha}  ${promotedFile}\n`, 'utf8')
    await writeFile(manifestOutPath, JSON.stringify(signedPromoted, null, 2) + '\n', 'utf8')

    process.stdout.write(
      JSON.stringify(
        {
          ok: true,
          promotedFrom: sourceManifest.version,
          version: targetVersion,
          channel: targetChannel,
          commit: sourceManifest.commit,
          archiveFile: promotedFile,
          archivePath: archiveOutPath,
          archiveSha256: promotedSha,
          archiveSize: promotedBytes.byteLength,
          manifestPath: manifestOutPath,
          keyId,
        },
        null,
        2,
      ) + '\n',
    )
  } finally {
    rmSync(tempExtract, { recursive: true, force: true })
  }
}

async function main() {
  const [subcommand, ...rest] = process.argv.slice(2)
  const flags = parseFlags(rest)
  switch (subcommand) {
    case 'keygen':
      await runKeygen(flags)
      break
    case 'fingerprint':
      await runFingerprint(flags)
      break
    case 'build':
      await runBuild(flags)
      break
    case 'verify':
      await runVerify(flags)
      break
    case 'promote':
      await runPromote(flags)
      break
    default:
      throw new Error(
        `Unknown subcommand '${subcommand ?? ''}'. Expected: keygen | fingerprint | build | verify | promote`,
      )
  }
}

main().catch(err => {
  console.error(`[bundle-tool] ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
