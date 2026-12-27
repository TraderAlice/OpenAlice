import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { describe, expect, it } from 'vitest'
import YAML from 'yaml'

const repositoryRoot = resolve(import.meta.dirname, '../../..')
const workflowsDir = join(repositoryRoot, '.github/workflows')
const cliScriptsDir = join(repositoryRoot, 'scripts/cli')

function walkFiles(directory) {
  const results = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = join(directory, entry.name)
    if (entry.isDirectory()) results.push(...walkFiles(fullPath))
    else if (entry.isFile()) results.push(fullPath)
  }
  return results
}

describe('CI release workflows & CLI scriptified broker readiness', () => {
  const workflowFiles = readdirSync(workflowsDir)
    .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
    .sort()

  it('parses every .github/workflows/*.yml file with valid YAML syntax, DAG needs, and local workflow_call inputs', () => {
    expect(workflowFiles.length).toBeGreaterThan(0)
    const parsedByPath = new Map()

    for (const file of workflowFiles) {
      const fullPath = join(workflowsDir, file)
      const source = readFileSync(fullPath, 'utf8')
      const doc = YAML.parseDocument(source)
      expect(doc.errors, `${file} YAML syntax errors`).toEqual([])
      const parsed = doc.toJS()
      expect(parsed).toBeTypeOf('object')
      expect(parsed.jobs, `${file} must define jobs`).toBeTypeOf('object')
      parsedByPath.set(`.github/workflows/${file}`, { file, parsed })
    }

    for (const { file, parsed } of parsedByPath.values()) {
      const jobIds = new Set(Object.keys(parsed.jobs))
      expect(jobIds.size, `${file} must have at least one job`).toBeGreaterThan(0)

      for (const [jobId, job] of Object.entries(parsed.jobs)) {
        const needsList = Array.isArray(job.needs)
          ? job.needs
          : typeof job.needs === 'string'
            ? [job.needs]
            : []
        for (const neededJob of needsList) {
          expect(
            jobIds.has(neededJob),
            `${file}: job "${jobId}" has dangling needs reference "${neededJob}"`,
          ).toBe(true)
          expect(neededJob, `${file}: job "${jobId}" cannot depend on itself`).not.toBe(jobId)
        }

        // Verify needs.<jobId>. expressions in job `if` refer only to declared `needs`
        if (typeof job.if === 'string') {
          const referencedNeeds = [...job.if.matchAll(/\bneeds\.([A-Za-z0-9_-]+)\./g)].map((m) => m[1])
          for (const ref of referencedNeeds) {
            expect(
              needsList.includes(ref),
              `${file}: job "${jobId}" if-condition references needs.${ref}, which is not in job.needs`,
            ).toBe(true)
          }
        }

        // Verify local reusable workflow calls pass only declared workflow_call inputs
        if (typeof job.uses === 'string' && job.uses.startsWith('./.github/workflows/')) {
          const calleeKey = job.uses.slice(2)
          const callee = parsedByPath.get(calleeKey)
          expect(callee, `${file}: job "${jobId}" calls missing local workflow ${job.uses}`).toBeDefined()
          const declaredInputs = new Set(Object.keys(callee.parsed.on?.workflow_call?.inputs ?? {}))
          for (const passedInput of Object.keys(job.with ?? {})) {
            expect(
              declaredInputs.has(passedInput),
              `${file}: job "${jobId}" passes undeclared input "${passedInput}" to ${job.uses}`,
            ).toBe(true)
          }
        }
      }
    }
  })

  it('retires all legacy broker-packs build matrix and deleted uta-broker references from workflows and CLI scripts', () => {
    const forbiddenPatterns = [
      'broker-packs:build',
      'broker-packs:upgrade-smoke',
      'OpenAlice-Broker-Packs-',
      'uta-broker-',
      'dev-broker-binding',
      'writeDevBrokerBinding',
      'readDevBrokerCatalog',
      'build-broker-packs',
      'build-dev-broker-packs',
      'broker-packs-windows',
    ]

    const checkedFiles = [
      ...workflowFiles.map((file) => join(workflowsDir, file)),
      ...walkFiles(cliScriptsDir),
    ]

    const violations = []
    for (const filePath of checkedFiles) {
      if (!statSync(filePath).isFile()) continue
      const content = readFileSync(filePath, 'utf8')
      for (const pattern of forbiddenPatterns) {
        if (content.includes(pattern)) {
          violations.push(`${filePath.slice(repositoryRoot.length + 1)} contains "${pattern}"`)
        }
      }
    }
    expect(violations).toEqual([])
  })

  it('guards required scriptified built-ins in standalone CLI release builders', () => {
    const bunReleaseSource = readFileSync(join(cliScriptsDir, 'build-bun-release.ts'), 'utf8')
    for (const requiredScript of [
      'default/datafeeds/yfinance.ts',
      'default/newsfeeds/yfinance.ts',
      'default/brokers/ibkr/index.ts',
    ]) {
      expect(bunReleaseSource).toContain(`'${requiredScript}'`)
    }
  })
})
