import { migration as migration_0044_dispatch_communication } from './0044_dispatch_communication/index.js'
import { migration as migration_0045_auto_update_workspaces } from './0045_auto_update_workspaces/index.js'
import { migration as migration_0046_market_first_activity_bar } from './0046_market_first_activity_bar/index.js'
import { migration as migration_0047_retire_dead_yahoo_rss } from './0047_retire_dead_yahoo_rss/index.js'
import { migration as migration_0048_canvas_front_door_activity_bar } from './0048_canvas_front_door_activity_bar/index.js'
import { migration as migration_0049_single_omp_acp_harness } from './0049_single_omp_acp_harness/index.js'
/**
 * Ordered registry of migrations introduced after the 0.89.2-beta baseline.
 *
 * The development-era 0001–0038 chain is intentionally retired. It accumulated
 * assumptions about obsolete Workspace layouts and could be replayed by an old
 * or isolated process against a newer Workspace root. Fresh 0.89.2-beta homes
 * are seeded directly from current schemas and defaults instead.
 *
 * Keep future entries in numeric order and never reuse a retired id. The next
 * migration id is exported below. `pnpm build:migration-index` regenerates INDEX.md.
 */

import type { Migration } from './types.js'
import { migration as migration_0039_workspace_session_runtime_bindings } from './0039_workspace_session_runtime_bindings/index.js'
import { migration as migration_0040_unified_session_records } from './0040_unified_session_records/index.js'
import { migration as migration_0041_connector_desk_flag } from './0041_connector_desk_flag/index.js'
import { migration as migration_0042_workspace_default_agent } from './0042_workspace_default_agent/index.js'

import { migration as migration_0043_inbox_markdown_body } from './0043_inbox_markdown_body/index.js'

export const MIGRATION_BASELINE = '0.89.2-beta'
export const NEXT_MIGRATION_NUMBER = 50

export const REGISTRY: Migration[] = [
  migration_0039_workspace_session_runtime_bindings,
  migration_0040_unified_session_records,
  migration_0041_connector_desk_flag,
  migration_0042_workspace_default_agent,
  migration_0043_inbox_markdown_body,
  migration_0044_dispatch_communication,
  migration_0045_auto_update_workspaces,
  migration_0046_market_first_activity_bar,
  migration_0047_retire_dead_yahoo_rss,
  migration_0048_canvas_front_door_activity_bar,
  migration_0049_single_omp_acp_harness,
]
