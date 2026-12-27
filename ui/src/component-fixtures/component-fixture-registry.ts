import {
  isComponentFixture,
  type ComponentFixture,
  type ComponentFixtureModule,
} from './component-fixture'

const fixtureModuleLoaders = import.meta.glob<ComponentFixtureModule>('../**/*.fixture.tsx')

export interface ComponentFixtureEntry {
  readonly id: string
  readonly file: string
  readonly exportName: string
  readonly fixture: ComponentFixture
}

function fixtureFileToBaseId(file: string): string {
  return file
    .replace(/^\.\.\//, '')
    .replace(/^components\//, '')
    .replace(/^pages\//, '')
    .replace(/\.fixture\.tsx$/, '')
}

function collectFixtures(file: string, mod: ComponentFixtureModule): ComponentFixtureEntry[] {
  const baseId = fixtureFileToBaseId(file)
  return Object.entries(mod).flatMap(([exportName, value]) =>
    isComponentFixture(value)
      ? [{
          id: `${baseId}:${exportName}`,
          file: `ui/src/${file.slice(3)}`,
          exportName,
          fixture: value,
        }]
      : [],
  )
}

export async function listComponentFixtures(): Promise<ComponentFixtureEntry[]> {
  const groups = await Promise.all(
    Object.entries(fixtureModuleLoaders).map(async ([file, load]) =>
      collectFixtures(file, await load()),
    ),
  )
  return groups.flat().sort((a, b) => a.id.localeCompare(b.id))
}

export async function loadComponentFixture(query: string): Promise<ComponentFixtureEntry> {
  const all = await listComponentFixtures()
  const exact = all.find((e) => e.id === query)
  if (exact) return exact
  const byBase = all.find((e) => e.id.startsWith(`${query}:`))
  if (byBase) return byBase
  throw new Error(
    `Unknown fixture "${query}". Available fixtures: ${all.map((e) => e.id).join(', ') || 'none'}`,
  )
}
