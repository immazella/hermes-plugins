/**
 * TEST-ONLY SDK HARNESS AND STATIC SDK SURFACE VERIFIER for `plugins/audit-center/desktop/plugin.js`.
 *
 * NOTE: This file is a test-only Node harness (not live Electron renderer verification).
 * Unlike a permissive mock, it parses the real Hermes Desktop SDK files:
 *   - `$HERMES_AGENT_ROOT/apps/desktop/src/sdk/index.ts`
 *   - `$HERMES_AGENT_ROOT/apps/desktop/src/sdk/areas.ts`
 *   - `$HERMES_AGENT_ROOT/apps/desktop/src/lib/icons.ts`
 *   - `$HERMES_AGENT_ROOT/apps/desktop/src/styles.css`
 * and verifies that every named import, icon name, and CSS variable used in `desktop/plugin.js`
 * actually exists on the real Hermes Desktop SDK surface.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const HERMES_AGENT_ROOT = process.env.HERMES_AGENT_ROOT || path.join(os.homedir(), '.hermes', 'hermes-agent');
const PLUGIN_JS_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)), '..', 'desktop', 'plugin.js'
);
const SDK_INDEX_PATH = path.resolve(
  path.join(HERMES_AGENT_ROOT, 'apps/desktop/src/sdk/index.ts')
);
const SDK_AREAS_PATH = path.resolve(
  path.join(HERMES_AGENT_ROOT, 'apps/desktop/src/sdk/areas.ts')
);
const SDK_ICONS_PATH = path.resolve(
  path.join(HERMES_AGENT_ROOT, 'apps/desktop/src/lib/icons.ts')
);
const SDK_STYLES_PATH = path.resolve(
  path.join(HERMES_AGENT_ROOT, 'apps/desktop/src/styles.css')
);

function extractRuntimeExportsFromTs(tsSource) {
  const exportedNames = new Set();
  for (const m of tsSource.matchAll(/export\s+(?:const|function|class)\s+([A-Za-z0-9_$]+)/g)) {
    exportedNames.add(m[1]);
  }
  for (const m of tsSource.matchAll(/export\s+\*\s+as\s+([A-Za-z0-9_$]+)\s+from/g)) {
    exportedNames.add(m[1]);
  }
  for (const m of tsSource.matchAll(/export\s+\{([\s\S]*?)\}/g)) {
    const body = m[1];
    for (const rawPart of body.split(',')) {
      const part = rawPart.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').trim();
      if (!part || part.startsWith('type ')) continue;
      const asMatch = part.match(/^([A-Za-z0-9_$]+)\s+as\s+([A-Za-z0-9_$]+)$/);
      if (asMatch) {
        exportedNames.add(asMatch[2]);
      } else if (/^[A-Za-z0-9_$]+$/.test(part)) {
        exportedNames.add(part);
      }
    }
  }
  return exportedNames;
}

async function runDesktopPluginTests() {
  const source = await fs.readFile(PLUGIN_JS_PATH, 'utf8');
  const sdkIndexSource = await fs.readFile(SDK_INDEX_PATH, 'utf8');
  const sdkAreasSource = await fs.readFile(SDK_AREAS_PATH, 'utf8');
  const sdkIconsSource = await fs.readFile(SDK_ICONS_PATH, 'utf8');
  const sdkStylesSource = await fs.readFile(SDK_STYLES_PATH, 'utf8');

  const actualSdkExports = new Set([
    ...extractRuntimeExportsFromTs(sdkIndexSource),
    ...extractRuntimeExportsFromTs(sdkAreasSource),
  ]);
  const actualIconExports = extractRuntimeExportsFromTs(sdkIconsSource);
  const actualCssVars = new Set(
    Array.from(sdkStylesSource.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g), (m) => m[1])
  );

  // 1. Verify import specifiers are strictly limited to @hermes/plugin-sdk, react, react/jsx-runtime
  const importRegex = /^\s*import\s+[\s\S]*?from\s+['"]([^'"]+)['"]/gm;
  const imports = [];
  let match;
  while ((match = importRegex.exec(source)) !== null) {
    imports.push(match[1]);
  }
  const allowedImports = new Set(['@hermes/plugin-sdk', 'react', 'react/jsx-runtime']);
  assert.ok(imports.length > 0, 'Plugin must have ESM imports');
  for (const spec of imports) {
    assert.ok(
      allowedImports.has(spec),
      `Forbidden import specifier in desktop/plugin.js: ${spec}`
    );
  }

  // 1b. Verify every named import from @hermes/plugin-sdk actually exists in the real SDK surface
  const sdkNamedImportRegex = /import\s+\{([\s\S]*?)\}\s+from\s+['"]@hermes\/plugin-sdk['"]/g;
  while ((match = sdkNamedImportRegex.exec(source)) !== null) {
    for (const rawSpec of match[1].split(',')) {
      const cleaned = rawSpec.trim();
      if (!cleaned) continue;
      const importedName = cleaned.split(/\s+as\s+/)[0].trim();
      assert.ok(
        actualSdkExports.has(importedName),
        `Plugin imports '${importedName}' from @hermes/plugin-sdk, but it is NOT exported by apps/desktop/src/sdk/index.ts!`
      );
    }
  }

  // 1c. Verify every icon destructured from `icons` actually exists in apps/desktop/src/lib/icons.ts
  const iconDestructureRegex = /const\s+\{([\s\S]*?)\}\s*=\s*icons\b/g;
  while ((match = iconDestructureRegex.exec(source)) !== null) {
    for (const rawIcon of match[1].split(',')) {
      const cleaned = rawIcon.trim();
      if (!cleaned) continue;
      const iconName = cleaned.split(':')[0].split('=')[0].trim();
      assert.ok(
        actualIconExports.has(iconName),
        `Plugin destructures '${iconName}' from icons, but it is NOT exported by apps/desktop/src/lib/icons.ts!`
      );
    }
  }

  // 2. Verify every CSS variable used in desktop/plugin.js is actually defined in apps/desktop/src/styles.css
  const cssVarRegex = /var\((--[a-zA-Z0-9_-]+)\)/g;
  while ((match = cssVarRegex.exec(source)) !== null) {
    const varName = match[1];
    assert.ok(
      actualCssVars.has(varName),
      `CSS variable ${varName} used in desktop/plugin.js does NOT exist in apps/desktop/src/styles.css!`
    );
  }

  // 3. Evaluate the ESM module inside a Node VM against the real SDK surface contract
  let currentEpoch = 7;
  const queryCalls = [];

  const mockSnapshot = {
    meta: {
      profile_name: 'all',
      profile_scope: 'all',
      profile_label_tr: 'Tüm yerel profiller (default, work)',
      available_profiles: ['default', 'work'],
      selected_profiles: ['default', 'work'],
      db_exists: true,
      db_read_only: true,
      schema_version: 7,
      has_session_model_usage_table: true,
      has_messages_table: true,
      has_sessions_table: true,
      generated_at: '2026-11-11T01:55:00Z',
      time_semantics_notice_tr:
        'Zaman filtresi oturumları başlangıç zamanına (started_at) göre seçer ve seçilen oturumların yaşam boyu kullanım toplamlarını gösterir.',
      profile_coverage: {
        default: { profile_name: 'default', status: 'ok', db_exists: true, session_count: 8 },
        work: { profile_name: 'work', status: 'ok', db_exists: true, session_count: 8 },
      },
      gemini_cli_coverage: {
        source_tag: 'Gemini CLI / CLI bildirimi',
        captured_executions_count: 13,
        captured_with_usage_count: 5,
        deduplicated_conversations_count: 4,
        superseded_snapshots_count: 1,
        missing_or_truncated_result_count: 8,
        conflicting_conversations_count: 0,
        warnings: [
          '8 Gemini CLI çalıştırmasında stream-json result olayı bulunmadığından token kullanımı bilinmiyor (0 olarak varsayılmaz).',
        ],
      },
    },
    costs: {
      summary: {
        total_sessions: 3,
        api_call_count: 6,
        input_tokens: 2500,
        output_tokens: 700,
        cache_read_tokens: 5200,
        cache_write_tokens: 50,
        reasoning_tokens: 350,
        total_tokens: 3450,
        actual_cost_usd: 0.018,
        estimated_cost_usd: 0.006,
        known_combined_cost_usd: 0.024,
        unknown_tokens: 1600,
        included_tokens: 600,
        status_counts: { actual: 1, estimated: 1, included: 1, unknown: 1 },
        session_status_counts: { actual: 1, estimated: 0, included: 1, unknown: 1 },
      },
      by_source_system: {
        hermes: {
          source_system: 'hermes',
          label_tr: 'Hermes',
          total_sessions: 2,
          api_call_count: 5,
          input_tokens: 1500,
          output_tokens: 500,
          cache_read_tokens: 200,
          cache_write_tokens: 50,
          reasoning_tokens: 300,
          total_tokens: 2250,
          actual_cost_usd: 0.018,
          estimated_cost_usd: 0.006,
        },
        gemini_cli: {
          source_system: 'gemini_cli',
          label_tr: 'Gemini CLI / CLI bildirimi',
          total_sessions: 1,
          api_call_count: 1,
          input_tokens: 1000,
          output_tokens: 200,
          cache_read_tokens: 5000,
          cache_write_tokens: 0,
          reasoning_tokens: 50,
          total_tokens: 1200,
          actual_cost_usd: 0.0,
          estimated_cost_usd: 0.0,
        },
      },
      by_session: [
        {
          composite_key: 'work:hermes:sess_1',
          profile_name: 'work',
          source_system: 'hermes',
          source_tag: 'Hermes',
          session_id: 'sess_1',
          source: 'cli',
          model: 'claude-3-7-sonnet',
          billing_provider: 'openrouter',
          billing_mode: 'pay_per_token',
          started_at: 1762800000,
          ended_at: 1762800600,
          input_tokens: 1000,
          output_tokens: 400,
          cache_read_tokens: 200,
          cache_write_tokens: 50,
          reasoning_tokens: 300,
          total_tokens: 1650,
          cost_status: 'actual',
          cost_source: 'provider_generation_api',
          actual_cost_usd: 0.018,
          estimated_cost_usd: 0.015,
          display_cost_usd: 0.018,
          has_unknown_slices: false,
          tasks: ['main'],
          record_origin: 'session_model_usage',
        },
        {
          composite_key: 'default:hermes:sess_included_1',
          profile_name: 'default',
          source_system: 'hermes',
          source_tag: 'Hermes',
          session_id: 'sess_included_1',
          source: 'cli',
          model: 'gpt-5.3-codex',
          billing_provider: 'openai-codex',
          billing_mode: 'subscription_included',
          started_at: 1762800700,
          ended_at: 1762800900,
          input_tokens: 500,
          output_tokens: 100,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
          reasoning_tokens: 0,
          total_tokens: 600,
          cost_status: 'included',
          cost_source: 'subscription',
          actual_cost_usd: 0.0,
          estimated_cost_usd: 0.0,
          display_cost_usd: null,
          has_unknown_slices: false,
          tasks: ['main'],
          record_origin: 'session_model_usage',
        },
        {
          composite_key: 'work:gemini_cli:conv_gemini_1',
          profile_name: 'work',
          source_system: 'gemini_cli',
          source_tag: 'Gemini CLI / CLI bildirimi',
          session_id: 'conv_gemini_1',
          source: 'gemini_cli',
          model: 'gemini-4-argon-high',
          billing_provider: 'gemini-cli',
          billing_mode: 'cli_reported_unpriced',
          started_at: 1762801000,
          ended_at: 1762801200,
          input_tokens: 1000,
          output_tokens: 200,
          cache_read_tokens: 5000,
          cache_write_tokens: 0,
          reasoning_tokens: 50,
          total_tokens: 1200,
          cost_status: 'unknown',
          cost_source: 'gemini_cli_reported',
          actual_cost_usd: 0.0,
          estimated_cost_usd: 0.0,
          display_cost_usd: null,
          has_unknown_slices: true,
          tasks: ['external_gemini_cli'],
          record_origin: 'gemini_cli_ledger',
        },
      ],
      by_model: [
        {
          model: 'claude-3-7-sonnet',
          billing_provider: 'openrouter',
          api_call_count: 3,
          input_tokens: 1000,
          output_tokens: 400,
          cache_read_tokens: 200,
          cache_write_tokens: 50,
          reasoning_tokens: 300,
          total_tokens: 1650,
          actual_cost_usd: 0.018,
          estimated_cost_usd: 0.015,
          cost_status: 'actual',
          unknown_slice_count: 0,
        },
        {
          model: 'gpt-5.3-codex',
          billing_provider: 'openai-codex',
          api_call_count: 2,
          input_tokens: 500,
          output_tokens: 100,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
          reasoning_tokens: 0,
          total_tokens: 600,
          actual_cost_usd: 0.0,
          estimated_cost_usd: 0.0,
          cost_status: 'included',
          unknown_slice_count: 0,
        },
      ],
      by_provider: [
        {
          billing_provider: 'openrouter',
          billing_mode: 'pay_per_token',
          api_call_count: 3,
          input_tokens: 1000,
          output_tokens: 400,
          cache_read_tokens: 200,
          cache_write_tokens: 50,
          reasoning_tokens: 300,
          total_tokens: 1650,
          actual_cost_usd: 0.018,
          estimated_cost_usd: 0.015,
          unknown_slice_count: 0,
        },
      ],
      by_task: [
        {
          task: 'main',
          api_call_count: 3,
          input_tokens: 1000,
          output_tokens: 400,
          cache_read_tokens: 200,
          cache_write_tokens: 50,
          reasoning_tokens: 300,
          total_tokens: 1650,
          actual_cost_usd: 0.018,
          estimated_cost_usd: 0.015,
          unknown_slice_count: 0,
        },
      ],
      reconciliation: {
        deduplicated_sessions_count: 2,
        sessions_with_residual_count: 0,
        sessions_without_smu_count: 0,
      },
    },
    operations: {
      total_count: 1,
      items: [
        {
          operation_id: 'sess_1:call_1',
          session_id: 'sess_1',
          source: 'cli',
          model: 'claude-3-7-sonnet',
          timestamp: 1762800100,
          tool_name: 'terminal',
          tool_call_id: 'call_1',
          effect_disposition: 'reconciled',
          outcome: 'result_returned',
          exit_code: 0,
          has_structured_error: false,
          approval_kind: 'smart_auto',
          approval_decision: 'approved',
          approval_actor: 'smart_approval',
          verification_notice_tr:
            'Araç yanıtı kaydedildi; harici yan etkinin gerçekleştiği yalnızca yanıt varlığıyla kanıtlanamaz.',
        },
      ],
    },
    approvals: {
      policy_snapshot: {
        available: true,
        status: 'ok',
        approval_mode: 'smart',
        smart_approval_enabled: true,
        sudo_action: 'ask',
        chmod_x_action: 'ask',
        tirith_enabled: true,
        tirith_fail_open: true,
        website_blocklist_enabled: false,
        website_blocklist_domain_count: 0,
        website_blocklist_shared_files_count: 0,
        redact_pii_logs: false,
        container_network_enabled: true,
        terminal_backend: 'local',
        enabled_plugins_count: 1,
        disabled_plugins_count: 0,
        mcp_servers_count: 0,
      },
      summary: {
        smart_auto_count: 1,
        user_explicit_count: 0,
        withdrawn_count: 0,
        denied_or_blocked_count: 0,
        total_approval_events: 1,
      },
      events: [
        {
          operation_id: 'sess_1:call_1',
          session_id: 'sess_1',
          source: 'cli',
          model: 'claude-3-7-sonnet',
          timestamp: 1762800100,
          tool_name: 'terminal',
          approval_kind: 'smart_auto',
          approval_decision: 'approved',
          approval_actor: 'smart_approval',
          outcome: 'result_returned',
          exit_code: 0,
        },
      ],
      evidence_gaps: {
        actor_identity: {
          available: false,
          status_tr: 'Mevcut değil',
          detail_tr: 'Aktör kimliği kaydedilmez.',
        },
        standalone_approval_log: {
          available: false,
          status_tr: 'Mevcut değil',
          detail_tr: 'Bağımsız onay tablosu yoktur.',
        },
        config_change_history: {
          available: false,
          status_tr: 'Mevcut değil',
          detail_tr: 'Yapılandırma değişiklik geçmişi tutulmaz.',
        },
        rbac_model: {
          available: false,
          status_tr: 'Mevcut değil',
          detail_tr: 'RBAC modeli yoktur.',
        },
      },
    },
    filter_options: {
      profiles: ['default', 'work'],
      source_systems: ['all', 'hermes', 'gemini_cli'],
      sources: ['cli', 'gemini_cli'],
      models: ['claude-3-7-sonnet', 'gemini-4-argon-high'],
      tools: ['terminal', 'agy_cli'],
    },
  };

  let stateSlot = 0;
  const stateStore = [];

  const mockReact = {
    useState(initial) {
      const idx = stateSlot++;
      if (!(idx in stateStore)) {
        stateStore[idx] = typeof initial === 'function' ? initial() : initial;
      }
      const setState = (val) => {
        stateStore[idx] = typeof val === 'function' ? val(stateStore[idx]) : val;
      };
      return [stateStore[idx], setState];
    },
    useEffect() {},
    useMemo(fn) {
      return fn();
    },
    useCallback(fn) {
      return fn;
    },
    useRef(initial) {
      return { current: initial };
    },
    createElement(type, props, ...children) {
      return { type, props: { ...(props || {}), children } };
    },
  };

  const mockJsxRuntime = {
    Fragment: Symbol.for('react.fragment'),
    jsx(type, props, key) {
      return { type, props: props || {}, key };
    },
    jsxs(type, props, key) {
      return { type, props: props || {}, key };
    },
  };

  const realIconsMap = {};
  for (const iconName of actualIconExports) {
    realIconsMap[iconName] = `${iconName}Icon`;
  }

  // Note: mockSdk intentionally does NOT expose top-level icon exports!
  const mockSdk = {
    ROUTES_AREA: 'routes',
    SIDEBAR_NAV_AREA: 'sidebar.nav',
    PALETTE_AREA: 'palette',
    Button: function Button(props) {
      return { type: 'button', props: props || {} };
    },
    Badge: function Badge(props) {
      return { type: 'span', props: props || {} };
    },
    icons: realIconsMap,
    host: {
      state: {
        profile: {
          get: () => 'work',
        },
        focusedSessionProfile: {
          get: () => 'work',
        },
        gateway: {
          get: () => 'open',
        },
      },
      navigate: () => {},
      notify: () => {},
      notifyError: () => {},
    },
    useValue(cell) {
      return cell && typeof cell.get === 'function' ? cell.get() : null;
    },
    gatewayActivationEpoch() {
      return currentEpoch;
    },
    useGatewayActivationEpoch() {
      return currentEpoch;
    },
    useQuery(opts) {
      queryCalls.push(opts);
      return {
        data: mockSnapshot,
        isLoading: false,
        isError: false,
        error: null,
        refetch: async () => ({ data: mockSnapshot }),
        isFetching: false,
      };
    },
  };

  // Transform ESM imports/export for evaluation in VM with our mock modules
  const transformed = source
    .replace(
      /import\s+\{([\s\S]*?)\}\s+from\s+['"]@hermes\/plugin-sdk['"];?/g,
      (_, names) => `const { ${names.replace(/\s+as\s+/g, ': ')} } = __modules['@hermes/plugin-sdk'];`
    )
    .replace(
      /import\s+\{([\s\S]*?)\}\s+from\s+['"]react['"];?/g,
      (_, names) => `const { ${names.replace(/\s+as\s+/g, ': ')} } = __modules['react'];`
    )
    .replace(
      /import\s+\{([\s\S]*?)\}\s+from\s+['"]react\/jsx-runtime['"];?/g,
      (_, names) => `const { ${names.replace(/\s+as\s+/g, ': ')} } = __modules['react/jsx-runtime'];`
    )
    .replace(/export\s+default\s+/, 'globalThis.__exportedPlugin = ');

  const sandbox = {
    __modules: {
      '@hermes/plugin-sdk': mockSdk,
      react: mockReact,
      'react/jsx-runtime': mockJsxRuntime,
    },
    URLSearchParams,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    JSON,
    Promise,
    Set,
    Map,
    Error,
    console,
  };
  sandbox.globalThis = sandbox;

  vm.runInNewContext(transformed, sandbox, { filename: 'desktop/plugin.js' });
  const plugin = sandbox.__exportedPlugin;

  assert.ok(plugin, 'Plugin default export must exist');
  assert.equal(plugin.id, 'audit-center');
  assert.equal(plugin.name, 'Denetim Merkezi');
  assert.equal(plugin.defaultEnabled, false);
  assert.equal(typeof plugin.register, 'function');

  // 4. Test register(ctx) against real PluginContext contract (ctx.register / ctx.registerMany / ctx.rest / ctx.files)
  const contributions = [];
  const writtenFiles = new Map();
  const mockFolder = { id: 'grant-1', path: '/tmp/mock-export-dir', name: 'mock-export-dir' };
  const mockCtx = {
    source: 'plugin:audit-center',
    register(c) {
      contributions.push(c);
      return () => {};
    },
    registerMany(cs) {
      for (const c of cs) contributions.push(c);
      return () => {};
    },
    rest: async () => mockSnapshot,
    files: {
      dataFolder: 'data',
      folders: async () => [mockFolder],
      requestFolder: async () => ({ ok: true, folder: mockFolder }),
      writeText: async (folderId, relPath, text, opts) => {
        assert.equal(folderId, 'grant-1', 'writeText must pass folder handle id as first argument');
        assert.equal(opts?.exclusive, true, 'writeText must use { exclusive: true }');
        writtenFiles.set(`${folderId}:${relPath}`, text);
        return { ok: true, path: relPath, size: text.length, mtimeMs: Date.now() };
      },
      readText: async (folderId, relPath) => {
        const text = writtenFiles.get(`${folderId}:${relPath}`) || '';
        return { ok: true, text, size: text.length, mtimeMs: Date.now() };
      },
    },
  };

  plugin.register(mockCtx);

  const areas = contributions.map((c) => c.area);
  assert.ok(areas.includes(mockSdk.ROUTES_AREA), 'Must register ROUTES_AREA');
  assert.ok(areas.includes(mockSdk.SIDEBAR_NAV_AREA), 'Must register SIDEBAR_NAV_AREA');
  assert.ok(areas.includes(mockSdk.PALETTE_AREA), 'Must register PALETTE_AREA');

  const routeContrib = contributions.find((c) => c.area === mockSdk.ROUTES_AREA);
  const routePath = routeContrib.data?.path || routeContrib.item?.path;
  assert.equal(routePath, '/audit-center');
  const renderPage = routeContrib.render || routeContrib.item?.component;
  assert.equal(typeof renderPage, 'function');

  // 5. Render the main component across all 4 tabs and inspect virtual tree text
  function collectText(node, out = []) {
    if (node == null || typeof node === 'boolean') return out;
    if (typeof node === 'string' || typeof node === 'number') {
      out.push(String(node));
      return out;
    }
    if (Array.isArray(node)) {
      for (const child of node) collectText(child, out);
      return out;
    }
    if (typeof node === 'object') {
      if (typeof node.type === 'function') {
        const rendered = node.type(node.props || {});
        collectText(rendered, out);
      } else if (node.props && 'children' in node.props) {
        collectText(node.props.children, out);
      }
    }
    return out;
  }

  for (const tab of ['costs', 'operations', 'approvals', 'reports']) {
    stateSlot = 0;
    stateStore[0] = tab; // activeTab state
    const tree = renderPage({});
    const renderedText = collectText(tree).join(' ');
    assert.ok(renderedText.includes('Denetim Merkezi'), 'Header must include Denetim Merkezi');
    assert.ok(renderedText.includes('Maliyetler'), 'Must include Maliyetler tab');
    assert.ok(renderedText.includes('İşlem Geçmişi'), 'Must include İşlem Geçmişi tab');
    assert.ok(renderedText.includes('Yetkiler ve Onaylar'), 'Must include Yetkiler ve Onaylar tab');
    assert.ok(renderedText.includes('Raporlar'), 'Must include Raporlar tab');

    if (tab === 'costs') {
      assert.ok(
        !renderedText.includes('Abonelik Dahil ($0.00)'),
        'Subscription-included rows must NOT claim invoice-confirmed $0.00'
      );
      assert.ok(
        renderedText.includes('Ayrı ücret doğrulanmadı') ||
          renderedText.includes('Ayrı Ücret Doğrulanmadı'),
        'Subscription-included rows must state separate charge not verified'
      );
    }
  }

  // Verify useQuery config
  assert.ok(queryCalls.length > 0, 'Component must call useQuery');
  const firstQuery = queryCalls[0];
  assert.ok(
    firstQuery.refetchInterval >= 15000,
    `refetchInterval must be >= 15000, got ${firstQuery.refetchInterval}`
  );
  assert.ok(
    Array.isArray(firstQuery.queryKey) &&
      firstQuery.queryKey.includes('work') &&
      firstQuery.queryKey.includes(currentEpoch),
    'queryKey must include active profile and gatewayActivationEpoch'
  );

  console.log('ALL DESKTOP PLUGIN TESTS PASSED');
}

runDesktopPluginTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
