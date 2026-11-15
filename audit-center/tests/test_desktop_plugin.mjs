/**
 * Desktop tests for `audit-center/desktop/plugin.js` (run: `node --test tests/test_desktop_plugin.mjs`).
 *
 * This is a test-only Node harness, not live Electron renderer verification. Instead of a
 * permissive mock it parses the real Hermes Desktop SDK sources:
 *   - `$HERMES_AGENT_ROOT/apps/desktop/src/sdk/index.ts`
 *   - `$HERMES_AGENT_ROOT/apps/desktop/src/sdk/areas.ts`
 *   - `$HERMES_AGENT_ROOT/apps/desktop/src/lib/icons.ts`
 *   - `$HERMES_AGENT_ROOT/apps/desktop/src/styles.css`
 * and checks that every named import, icon name and CSS variable used by the plugin exists there.
 * It then evaluates the plugin in a `vm` sandbox with a mock SDK and renders the page tree in
 * Turkish and English.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const HERMES_AGENT_ROOT = process.env.HERMES_AGENT_ROOT || path.join(os.homedir(), '.hermes', 'hermes-agent');
const PLUGIN_JS_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'desktop', 'plugin.js');
const SDK_INDEX_PATH = path.join(HERMES_AGENT_ROOT, 'apps/desktop/src/sdk/index.ts');
const SDK_AREAS_PATH = path.join(HERMES_AGENT_ROOT, 'apps/desktop/src/sdk/areas.ts');
const SDK_ICONS_PATH = path.join(HERMES_AGENT_ROOT, 'apps/desktop/src/lib/icons.ts');
const SDK_STYLES_PATH = path.join(HERMES_AGENT_ROOT, 'apps/desktop/src/styles.css');

/** Letters that only occur in Turkish text (the residual check for English renders). */
const TURKISH_ONLY_LETTERS = /[ğüşıöçİĞÜŞÖÇ]/;

function extractRuntimeExportsFromTs(tsSource) {
  const exportedNames = new Set();
  for (const m of tsSource.matchAll(/export\s+(?:const|function|class)\s+([A-Za-z0-9_$]+)/g)) {
    exportedNames.add(m[1]);
  }
  for (const m of tsSource.matchAll(/export\s+\*\s+as\s+([A-Za-z0-9_$]+)\s+from/g)) {
    exportedNames.add(m[1]);
  }
  for (const m of tsSource.matchAll(/export\s+\{([\s\S]*?)\}/g)) {
    for (const rawPart of m[1].split(',')) {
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
const actualCssVars = new Set(Array.from(sdkStylesSource.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g), (m) => m[1]));

// Fixture data. Some strings are deliberately Turkish: they stand for backend/user data, which
// the English residual check excludes.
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
      actor_identity: { available: false, status_tr: 'Mevcut değil', detail_tr: 'Aktör kimliği kaydedilmez.' },
      standalone_approval_log: { available: false, status_tr: 'Mevcut değil', detail_tr: 'Bağımsız onay tablosu yoktur.' },
      config_change_history: {
        available: false,
        status_tr: 'Mevcut değil',
        detail_tr: 'Yapılandırma değişiklik geçmişi tutulmaz.',
      },
      rbac_model: { available: false, status_tr: 'Mevcut değil', detail_tr: 'RBAC modeli yoktur.' },
      // A gap key this desktop build does not know: its backend text is shown verbatim.
      future_gap_from_newer_backend: {
        available: false,
        status_tr: 'Mevcut değil',
        detail_tr: 'Daha yeni bir arka ucun açıklaması.',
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

function collectStrings(value, out = new Set()) {
  if (typeof value === 'string') out.add(value);
  else if (Array.isArray(value)) value.forEach((v) => collectStrings(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => collectStrings(v, out));
  return out;
}
const FIXTURE_STRINGS = collectStrings(mockSnapshot);

/** Rewrite the ESM module so it can run in a `vm` context against mock modules. */
function transformForVm(code) {
  const namedExports = [];
  const body = code
    .replace(
      /import\s+\*\s+as\s+([A-Za-z0-9_$]+)\s+from\s+['"]@hermes\/plugin-sdk['"];?/g,
      (_, name) => `const ${name} = __modules['@hermes/plugin-sdk'];`
    )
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
    .replace(/^export\s+(const|function)\s+([A-Za-z0-9_$]+)/gm, (_, kind, name) => {
      namedExports.push(name);
      return `${kind} ${name}`;
    })
    .replace(/export\s+default\s+/, 'globalThis.__exportedPlugin = ');
  return `${body}\nglobalThis.__namedExports = { ${namedExports.join(', ')} };`;
}

/**
 * Load the plugin in a fresh sandbox.
 * options.appLocale: value of useI18n().locale (undefined → host without useI18n)
 * options.storage:   initial ctx.storage contents (Map-like object) or null for "no ctx.storage"
 * options.localStorage / options.navigatorLanguage / options.i18nProbe: host environment
 * options.systemLang: system language reported by the backend ('tr' | 'en'): snapshots carry
 *                    `meta.system_lang` and `GET /locale` answers. null → a current backend that
 *                    could not detect it (`system_lang: null`, English when the request has no `lang`).
 *                    Undefined → an older backend (no `system_lang`, no `/locale`, Turkish default).
 */
function loadPlugin(options = {}) {
  const env = {
    epoch: 7,
    queryCalls: [],
    restCalls: [],
    contributions: [],
    disposed: [],
    storageWrites: [],
    stateStore: [],
    stateSlot: 0,
  };

  const mockReact = {
    useState(initial) {
      const idx = env.stateSlot++;
      if (!(idx in env.stateStore)) {
        env.stateStore[idx] = typeof initial === 'function' ? initial() : initial;
      }
      const setState = (val) => {
        env.stateStore[idx] = typeof val === 'function' ? val(env.stateStore[idx]) : val;
      };
      return [env.stateStore[idx], setState];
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

  const newBackend = options.systemLang !== undefined;
  /** Snapshot as the mock backend would answer a request with `requestLang` (null = no `lang`). */
  const snapshotFor = (requestLang) => {
    const meta = { ...mockSnapshot.meta };
    if (newBackend) {
      meta.lang = requestLang || options.systemLang || 'en';
      meta.system_lang = options.systemLang;
    } else {
      meta.lang = requestLang || 'tr';
    }
    return { ...mockSnapshot, meta };
  };

  const realIconsMap = {};
  for (const iconName of actualIconExports) realIconsMap[iconName] = `${iconName}Icon`;

  // mockSdk intentionally does NOT expose top-level icon exports.
  const mockSdk = {
    ROUTES_AREA: 'routes',
    SIDEBAR_NAV_AREA: 'sidebar.nav',
    PALETTE_AREA: 'palette',
    icons: realIconsMap,
    host: {
      state: {
        profile: { get: () => 'work' },
        focusedSessionProfile: { get: () => 'work' },
        gateway: { get: () => 'open' },
      },
      navigate: () => {},
      notify: () => {},
      notifyError: () => {},
    },
    useValue(cell) {
      return cell && typeof cell.get === 'function' ? cell.get() : null;
    },
    gatewayActivationEpoch() {
      return env.epoch;
    },
    useGatewayActivationEpoch() {
      return env.epoch;
    },
    useQuery(opts) {
      env.queryCalls.push(opts);
      return {
        data: newBackend ? snapshotFor(null) : mockSnapshot,
        isLoading: false,
        isError: false,
        error: null,
        refetch: async () => ({ data: mockSnapshot }),
        isFetching: false,
      };
    },
  };
  if (options.appLocale !== undefined) {
    mockSdk.useI18n = () => ({ locale: options.appLocale });
  }

  const sandbox = {
    __modules: { '@hermes/plugin-sdk': mockSdk, react: mockReact, 'react/jsx-runtime': mockJsxRuntime },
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
  if (options.navigatorLanguage) sandbox.navigator = { language: options.navigatorLanguage };
  if (options.localStorage) sandbox.localStorage = options.localStorage;
  sandbox.globalThis = sandbox;

  vm.runInNewContext(transformForVm(source), sandbox, { filename: 'desktop/plugin.js' });

  const writtenFiles = new Map();
  const mockFolder = { id: 'grant-1', path: '/tmp/mock-export-dir', name: 'mock-export-dir' };
  const storageData = options.storage === null ? null : new Map(Object.entries(options.storage || {}));
  const mockCtx = {
    source: 'plugin:audit-center',
    register(c) {
      env.contributions.push(c);
      return () => env.disposed.push(c.id);
    },
    registerMany(cs) {
      for (const c of cs) env.contributions.push(c);
      return () => cs.forEach((c) => env.disposed.push(c.id));
    },
    rest: async (subPath) => {
      env.restCalls.push(subPath);
      if (subPath.startsWith('/export')) {
        return { filename: 'hermes-audit-work-all.csv', content: 'record_type,id\ncost_session,sess_1\n' };
      }
      if (subPath === '/locale') {
        if (!newBackend) throw new Error('404 Not Found');
        return { system_language: options.systemLang };
      }
      if (subPath.startsWith('/snapshot')) {
        const query = subPath.includes('?') ? subPath.slice(subPath.indexOf('?') + 1) : '';
        return snapshotFor(new URLSearchParams(query).get('lang'));
      }
      return mockSnapshot;
    },
    files: {
      dataFolder: 'data',
      folders: async () => [mockFolder],
      requestFolder: async () => ({ ok: true, folder: mockFolder }),
      writeText: async (folderId, relPath, text, opts) => {
        assert.equal(folderId, 'grant-1', 'writeText must pass the folder handle id first');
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
  if (storageData) {
    mockCtx.storage = {
      get: (key, fallback) => (storageData.has(key) ? storageData.get(key) : fallback),
      set: (key, value) => {
        env.storageWrites.push([key, value]);
        storageData.set(key, value);
      },
      remove: (key) => storageData.delete(key),
    };
  }
  if (options.i18nProbe) {
    mockCtx.i18n = {
      register: () => () => {},
      t: () => options.i18nProbe,
      onLocaleChange: (listener) => {
        env.localeListener = listener;
        return () => {};
      },
    };
  }

  const plugin = sandbox.__exportedPlugin;
  plugin.register(mockCtx);
  const routeContrib = env.contributions.find((c) => c.area === mockSdk.ROUTES_AREA);
  const renderPage = routeContrib.render || routeContrib.item?.component;

  return {
    env,
    plugin,
    exports: sandbox.__namedExports,
    mockSdk,
    mockCtx,
    storageData,
    routeContrib,
    /** Render with fresh hook state (pass `keepState` to re-render after an interaction). */
    render(tab = 'costs', { keepState = false } = {}) {
      if (!keepState) env.stateStore = [];
      env.stateSlot = 0;
      env.stateStore[0] = tab; // slot 0 is the activeTab state
      return renderPage({});
    },
    latest(area) {
      return env.contributions.filter((c) => c.area === area).at(-1);
    },
  };
}

/** Text of a virtual tree: children plus user-visible string props (title, aria-label, placeholder). */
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
      collectText(node.type(node.props || {}), out);
      return out;
    }
    for (const prop of ['title', 'aria-label', 'placeholder']) {
      if (typeof node.props?.[prop] === 'string') out.push(node.props[prop]);
    }
    if (node.props && 'children' in node.props) collectText(node.props.children, out);
  }
  return out;
}

function findNode(node, predicate) {
  if (node == null || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findNode(child, predicate);
      if (hit) return hit;
    }
    return null;
  }
  if (predicate(node)) return node;
  return findNode(node.props?.children, predicate);
}

function buttonWithText(tree, text) {
  return findNode(
    tree,
    (n) => n.type === 'button' && collectText(n.props?.children).join(' ').includes(text)
  );
}

const TABS = ['costs', 'operations', 'approvals', 'reports'];

// ── Static checks against the real SDK sources ─────────────────────────────────────────────

test('imports only @hermes/plugin-sdk / react specifiers, and every named SDK import exists', () => {
  const imports = Array.from(source.matchAll(/^\s*import\s+[\s\S]*?from\s+['"]([^'"]+)['"]/gm), (m) => m[1]);
  assert.ok(imports.length > 0, 'Plugin must have ESM imports');
  const allowed = new Set(['@hermes/plugin-sdk', 'react', 'react/jsx-runtime']);
  for (const spec of imports) assert.ok(allowed.has(spec), `Forbidden import specifier: ${spec}`);

  for (const m of source.matchAll(/import\s+\{([\s\S]*?)\}\s+from\s+['"]@hermes\/plugin-sdk['"]/g)) {
    for (const rawSpec of m[1].split(',')) {
      const name = rawSpec.trim().split(/\s+as\s+/)[0].trim();
      if (!name) continue;
      assert.ok(actualSdkExports.has(name), `'${name}' is not exported by apps/desktop/src/sdk/index.ts`);
    }
  }
  // useI18n is read through the namespace import (optional on older hosts) but must exist today.
  assert.ok(actualSdkExports.has('useI18n'), 'SDK must export useI18n');
  assert.match(source, /import\s+\*\s+as\s+sdk\s+from\s+['"]@hermes\/plugin-sdk['"]/);
});

test('every icon and CSS variable used exists in the real desktop sources', () => {
  for (const m of source.matchAll(/const\s+\{([\s\S]*?)\}\s*=\s*icons\b/g)) {
    for (const rawIcon of m[1].split(',')) {
      const iconName = rawIcon.trim().split(':')[0].split('=')[0].trim();
      if (!iconName) continue;
      assert.ok(actualIconExports.has(iconName), `Icon '${iconName}' is not exported by lib/icons.ts`);
    }
  }
  for (const m of source.matchAll(/var\((--[a-zA-Z0-9_-]+)\)/g)) {
    assert.ok(actualCssVars.has(m[1]), `CSS variable ${m[1]} is not defined in styles.css`);
  }
});

// ── Catalog and language resolution ────────────────────────────────────────────────────────

test('catalog: tr and en have exactly the same keys and no empty strings', () => {
  const { MESSAGES } = loadPlugin().exports;
  const trKeys = Object.keys(MESSAGES.tr).sort();
  const enKeys = Object.keys(MESSAGES.en).sort();
  assert.deepEqual(trKeys.filter((k) => !enKeys.includes(k)), [], 'keys missing in en');
  assert.deepEqual(enKeys.filter((k) => !trKeys.includes(k)), [], 'keys missing in tr');
  for (const lang of ['tr', 'en']) {
    for (const [key, value] of Object.entries(MESSAGES[lang])) {
      assert.equal(typeof value, 'string', `${lang}.${key} must be a string`);
      assert.ok(value.length > 0, `${lang}.${key} must not be empty`);
    }
  }
});

test('catalog: placeholders match between languages and English has no Turkish letters', () => {
  const { MESSAGES } = loadPlugin().exports;
  const vars = (s) => Array.from(s.matchAll(/\{(\w+)\}/g), (m) => m[1]).sort();
  for (const key of Object.keys(MESSAGES.tr)) {
    assert.deepEqual(vars(MESSAGES.en[key]), vars(MESSAGES.tr[key]), `placeholders differ for ${key}`);
    assert.ok(!TURKISH_ONLY_LETTERS.test(MESSAGES.en[key]), `en.${key} contains Turkish letters`);
  }
});

test('resolveLang(pref, systemLang, appLocale): preference, then system language, then app locale', () => {
  const { resolveLang } = loadPlugin().exports;
  const table = [
    // An explicit preference wins over everything.
    ['tr', 'en', 'en-US', 'tr'],
    ['en', 'tr', 'tr-TR', 'en'],
    // Auto follows the system language reported by the backend, over the app locale.
    ['auto', 'tr', 'en-US', 'tr'],
    ['auto', 'en', 'tr-TR', 'en'],
    ['auto', 'TR', 'en', 'tr'],
    ['auto', 'tr-TR', 'en', 'tr'],
    ['auto', 'en-GB', 'tr', 'en'],
    // No (usable) system language (older backend) → app locale; tr* is Turkish, anything else English.
    ['auto', undefined, 'tr-TR', 'tr'],
    ['auto', null, 'tr', 'tr'],
    ['auto', '', 'TR', 'tr'],
    ['auto', 'de', 'tr-TR', 'tr'],
    ['auto', null, 'en-GB', 'en'],
    ['auto', null, 'de-DE', 'en'],
    ['auto', null, 'zh-CN', 'en'],
    ['auto', null, '', 'en'],
    ['auto', undefined, undefined, 'en'],
    ['auto', null, null, 'en'],
    // A missing or invalid preference behaves as Auto.
    [undefined, 'tr', 'en-US', 'tr'],
    ['garbage', 'en', 'tr-TR', 'en'],
    ['garbage', null, 'tr-TR', 'tr'],
  ];
  for (const [pref, system, locale, expected] of table) {
    assert.equal(resolveLang(pref, system, locale), expected, `resolveLang(${pref}, ${system}, ${locale})`);
  }
});

test('t(): interpolates {vars}, falls back to English, then to the key', () => {
  const { t, MESSAGES } = loadPlugin().exports;
  assert.equal(t('tr', 'header.profile', { name: 'work' }), 'Profil: work');
  assert.equal(t('en', 'header.profile', { name: 'work' }), 'Profile: work');
  assert.equal(t('en', 'header.profile'), 'Profile: {name}');
  MESSAGES.en.__onlyEnglish = 'only english';
  try {
    assert.equal(t('tr', '__onlyEnglish'), 'only english');
  } finally {
    delete MESSAGES.en.__onlyEnglish;
  }
  assert.equal(t('tr', 'no.such.key'), 'no.such.key');
  assert.equal(t('xx', 'tab.costs'), 'Costs');
});

// ── Registration ───────────────────────────────────────────────────────────────────────────

test('registers the route, sidebar entry and palette command with stable ids', () => {
  const app = loadPlugin({ storage: { language: 'tr' } });
  assert.equal(app.plugin.id, 'audit-center');
  assert.equal(app.plugin.name, 'Audit Center');
  assert.equal(app.plugin.defaultEnabled, false);
  assert.equal(typeof app.plugin.register, 'function');

  const areas = app.env.contributions.map((c) => c.area);
  for (const area of ['routes', 'sidebar.nav', 'palette']) assert.ok(areas.includes(area), `missing ${area}`);
  assert.equal(app.routeContrib.data?.path, '/audit-center');
  assert.equal(typeof app.routeContrib.render, 'function');
  assert.equal(app.latest('sidebar.nav').id, 'audit-center.nav');
  assert.equal(app.latest('palette').id, 'audit-center.palette.open');
});

test('registration labels follow the preference and the host locale probe, and relabel on change', () => {
  const trApp = loadPlugin({ storage: { language: 'tr' }, i18nProbe: 'en' });
  assert.equal(trApp.latest('sidebar.nav').data.label, 'Denetim Merkezi');
  assert.match(trApp.latest('palette').data.label, /^Denetim Merkezi: Aç/);

  const autoApp = loadPlugin({ storage: {}, i18nProbe: 'en' });
  assert.equal(autoApp.latest('sidebar.nav').data.label, 'Audit Center');
  assert.equal(autoApp.routeContrib.data.title, 'Audit Center');

  const autoTr = loadPlugin({ storage: {}, i18nProbe: 'tr' });
  assert.equal(autoTr.latest('sidebar.nav').data.label, 'Denetim Merkezi');

  // Switching the language on the page re-registers the labels (old ones are disposed).
  const tree = autoApp.render('costs');
  const select = findNode(tree, (n) => n.props?.['data-testid'] === 'audit-center-language');
  select.props.onChange({ target: { value: 'tr' } });
  assert.ok(autoApp.env.disposed.includes('audit-center.nav'), 'old nav label must be disposed');
  assert.equal(autoApp.latest('sidebar.nav').data.label, 'Denetim Merkezi');
  // ...and a host locale change does the same.
  assert.equal(typeof autoApp.env.localeListener, 'function');
});

// ── Rendering ──────────────────────────────────────────────────────────────────────────────

test('Turkish render keeps the existing Turkish UI on every tab', () => {
  const app = loadPlugin({ storage: { language: 'tr' }, appLocale: 'en' });
  for (const tab of TABS) {
    const text = collectText(app.render(tab)).join(' ');
    assert.ok(text.includes('Denetim Merkezi'), 'header must say Denetim Merkezi');
    for (const label of ['Maliyetler', 'İşlem Geçmişi', 'Yetkiler ve Onaylar', 'Raporlar']) {
      assert.ok(text.includes(label), `must include the ${label} tab`);
    }
    if (tab === 'costs') {
      assert.ok(!text.includes('Abonelik Dahil ($0.00)'), 'subscription rows must not claim an invoiced $0.00');
      assert.ok(
        text.includes('Ayrı ücret doğrulanmadı') || text.includes('Ayrı Ücret Doğrulanmadı'),
        'subscription rows must say the separate charge is not verified'
      );
      assert.ok(text.includes('2.500'), 'Turkish number grouping (2.500)');
      assert.ok(text.includes('$0,0180'), 'Turkish decimal comma in USD ($0,0180)');
    }
    if (tab === 'approvals') {
      assert.ok(text.includes('Akıllı Otomatik Onaylar'));
      assert.ok(text.includes('Daha yeni bir arka ucun açıklaması.'), 'unknown gap text is shown verbatim');
    }
  }
});

test('English render has no Turkish-only letters outside fixture data, on every tab', () => {
  const app = loadPlugin({ storage: { language: 'en' }, appLocale: 'tr-TR' });
  for (const tab of TABS) {
    const pieces = collectText(app.render(tab));
    const text = pieces.join(' ');
    for (const label of ['Audit Center', 'Costs', 'Operations', 'Permissions & approvals', 'Reports']) {
      assert.ok(text.includes(label), `${tab}: must include ${label}`);
    }
    const leftovers = pieces.filter(
      (piece) =>
        TURKISH_ONLY_LETTERS.test(piece) &&
        !FIXTURE_STRINGS.has(piece) &&
        // The language selector names Turkish in Turkish on purpose (endonym).
        piece !== app.exports.LANGUAGE_NAMES.tr
    );
    assert.deepEqual(leftovers, [], `${tab}: Turkish text left in the English render`);
    if (tab === 'costs') {
      assert.ok(text.includes('separate charge not verified'));
      assert.ok(text.includes('2,500'), 'English number grouping (2,500)');
      assert.ok(text.includes('$0.0180'), 'English decimal point in USD ($0.0180)');
    }
  }
});

test('Auto on an older backend (no system_lang) follows useI18n().locale', () => {
  const trText = collectText(loadPlugin({ storage: {}, appLocale: 'tr' }).render('costs')).join(' ');
  assert.ok(trText.includes('Maliyetler'));
  const enText = collectText(loadPlugin({ storage: {}, appLocale: 'en' }).render('costs')).join(' ');
  assert.ok(enText.includes('Costs') && !enText.includes('Maliyetler'));
  const deText = collectText(loadPlugin({ storage: {}, appLocale: 'de' }).render('costs')).join(' ');
  assert.ok(deText.includes('Costs'), 'a non-Turkish app locale falls back to English');
});

test('Auto on an older backend falls back to navigator.language on hosts without useI18n', () => {
  const trText = collectText(loadPlugin({ storage: {}, navigatorLanguage: 'tr-TR' }).render('costs')).join(' ');
  assert.ok(trText.includes('Maliyetler'));
  const bare = collectText(loadPlugin({ storage: {} }).render('costs')).join(' ');
  assert.ok(bare.includes('Costs'), 'no locale information at all → English');
});

test('Auto follows the computer\'s system language from the backend over the app locale', () => {
  const trText = collectText(loadPlugin({ storage: {}, appLocale: 'en', systemLang: 'tr' }).render('costs')).join(' ');
  assert.ok(trText.includes('Maliyetler'), 'system tr + app en → Turkish');
  const enText = collectText(loadPlugin({ storage: {}, appLocale: 'tr', systemLang: 'en' }).render('costs')).join(' ');
  assert.ok(enText.includes('Costs') && !enText.includes('Maliyetler'), 'system en + app tr → English');
  // An explicit choice still wins over the system language.
  const pinned = collectText(loadPlugin({ storage: { language: 'en' }, systemLang: 'tr' }).render('costs')).join(' ');
  assert.ok(pinned.includes('Costs') && !pinned.includes('Maliyetler'));
});

test('the Auto option says it follows the computer\'s system language', () => {
  for (const [lang, phrase] of [['en', /system language/], ['tr', /sistem dili/]]) {
    const app = loadPlugin({ storage: { language: lang } });
    const select = findNode(app.render('costs'), (n) => n.props?.['data-testid'] === 'audit-center-language');
    const auto = Array.from(select.props.children).find((o) => o.props.value === 'auto');
    assert.match(auto.props.title, phrase, `${lang}: Auto option title`);
    assert.equal(auto.props.title, app.exports.t(lang, 'lang.autoTitle'));
    assert.match(app.exports.t(lang, 'lang.title'), phrase, `${lang}: selector title`);
  }
});

test('Auto snapshot request leaves lang to the backend and uses meta.system_lang; export sends it', async () => {
  const app = loadPlugin({ storage: {}, appLocale: 'en', systemLang: 'tr' });
  const tree = app.render('reports');
  const query = app.env.queryCalls.at(-1);
  assert.ok(query.queryKey.includes('auto'), 'Auto queries are keyed by the preference, not a guessed language');
  const before = app.env.restCalls.length;
  const result = await query.queryFn();
  const snapshotCalls = app.env.restCalls.slice(before).filter((p) => p.startsWith('/snapshot'));
  assert.equal(snapshotCalls.length, 1, 'one request, no extra round trip');
  assert.doesNotMatch(snapshotCalls[0], /\blang=/, 'no lang: the backend uses the system language');
  assert.equal(result.meta.lang, 'tr');

  await buttonWithText(tree, 'CSV Olarak Dışa Aktar').props.onClick();
  const exportCall = app.env.restCalls.find((p) => p.startsWith('/export'));
  assert.match(exportCall, /\blang=tr\b/, 'export text matches the resolved UI language');
});

test('Auto on an older backend without system_lang re-asks in the app-locale language once', async () => {
  const app = loadPlugin({ storage: {}, appLocale: 'en' });
  app.render('costs');
  const query = app.env.queryCalls.at(-1);
  const snapshotCallsSince = (env, start) => env.restCalls.slice(start).filter((p) => p.startsWith('/snapshot'));
  let before = app.env.restCalls.length;
  const first = await query.queryFn();
  let calls = snapshotCallsSince(app.env, before);
  assert.equal(calls.length, 2, calls.join(' | '));
  assert.doesNotMatch(calls[0], /\blang=/);
  assert.match(calls[1], /\blang=en\b/);
  assert.equal(first.meta.lang, 'en', 'the report text matches the English UI');
  // Later refreshes ask for the fallback language directly.
  before = app.env.restCalls.length;
  await query.queryFn();
  calls = snapshotCallsSince(app.env, before);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /\blang=en\b/);

  // When the old default (Turkish) already matches the app locale, one request is enough.
  const trApp = loadPlugin({ storage: {}, appLocale: 'tr' });
  trApp.render('costs');
  before = trApp.env.restCalls.length;
  const trResult = await trApp.env.queryCalls.at(-1).queryFn();
  assert.equal(snapshotCallsSince(trApp.env, before).length, 1);
  assert.equal(trResult.meta.lang, 'tr');
});

test('Auto snapshot queryKey carries the app-locale fallback so an older backend is not served stale', async () => {
  const keyFor = (appLocale) => {
    const app = loadPlugin({ storage: {}, appLocale });
    app.render('costs');
    return app.env.queryCalls.at(-1).queryKey;
  };
  const en = keyFor('en');
  const tr = keyFor('tr');
  assert.ok(en.includes('en'), en.join(','));
  assert.ok(tr.includes('tr'), tr.join(','));
  assert.notDeepEqual(en, tr, 'an app-locale change must re-key (and refetch) the Auto snapshot');
  // An explicit language is keyed by itself only.
  const pinned = loadPlugin({ storage: { language: 'en' }, appLocale: 'tr' });
  pinned.render('costs');
  assert.ok(!pinned.env.queryCalls.at(-1).queryKey.includes('tr'));
});

test('a current backend that reports system_lang null is treated like a missing one (app locale)', async () => {
  const app = loadPlugin({ storage: {}, appLocale: 'tr', systemLang: null });
  const text = collectText(app.render('costs')).join(' ');
  assert.ok(text.includes('Maliyetler'), 'null system language → app locale (tr)');
  const query = app.env.queryCalls.at(-1);
  const before = app.env.restCalls.length;
  const result = await query.queryFn();
  const calls = app.env.restCalls.slice(before).filter((p) => p.startsWith('/snapshot'));
  assert.match(calls.at(-1), /\blang=tr\b/, 'report text is re-asked in the app-locale language');
  assert.equal(result.meta.lang, 'tr');
  const enText = collectText(loadPlugin({ storage: {}, appLocale: 'en', systemLang: null }).render('costs')).join(' ');
  assert.ok(enText.includes('Costs') && !enText.includes('Maliyetler'));
});

test('registration asks GET /locale without blocking and relabels Auto entries to the system language', async () => {
  const app = loadPlugin({ storage: {}, i18nProbe: 'en', systemLang: 'tr' });
  // Registered synchronously with the app locale first...
  assert.equal(app.routeContrib.data.title, 'Audit Center');
  assert.ok(app.env.restCalls.includes('/locale'));
  await new Promise((resolve) => setImmediate(resolve));
  // ...then relabelled once the backend reports the system language.
  assert.ok(app.env.disposed.includes('audit-center.nav'));
  assert.equal(app.latest('sidebar.nav').data.label, 'Denetim Merkezi');

  // An explicit preference is not relabelled.
  const pinned = loadPlugin({ storage: { language: 'en' }, i18nProbe: 'en', systemLang: 'tr' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(pinned.latest('sidebar.nav').data.label, 'Audit Center');
  assert.ok(!pinned.env.disposed.includes('audit-center.nav'));

  // An older backend without /locale: the error is swallowed and the app-locale labels stay.
  const old = loadPlugin({ storage: {}, i18nProbe: 'tr' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(old.latest('sidebar.nav').data.label, 'Denetim Merkezi');
});

test('the language selector persists to ctx.storage and re-renders in the new language', () => {
  const app = loadPlugin({ storage: {}, appLocale: 'en' });
  let tree = app.render('costs');
  const select = findNode(tree, (n) => n.props?.['data-testid'] === 'audit-center-language');
  assert.ok(select, 'language selector must be rendered in the header');
  assert.equal(select.props.value, 'auto');
  // Array.from: the sandbox's arrays belong to another realm, which deepEqual treats as different.
  const optionValues = Array.from(select.props.children, (o) => o.props.value);
  assert.deepEqual(optionValues, ['auto', 'tr', 'en']);

  select.props.onChange({ target: { value: 'tr' } });
  assert.deepEqual(app.env.storageWrites.at(-1), ['language', 'tr']);
  tree = app.render('costs', { keepState: true });
  assert.ok(collectText(tree).join(' ').includes('Maliyetler'));

  // A fresh page reads the stored preference back.
  const reloaded = loadPlugin({ storage: Object.fromEntries(app.storageData), appLocale: 'en' });
  assert.ok(collectText(reloaded.render('costs')).join(' ').includes('Maliyetler'));

  // Invalid stored values fall back to Auto.
  const bad = loadPlugin({ storage: { language: 'fr' }, appLocale: 'en' });
  assert.ok(collectText(bad.render('costs')).join(' ').includes('Costs'));
});

test('without ctx.storage the preference uses localStorage, and a throwing localStorage is tolerated', () => {
  const store = new Map();
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };
  const app = loadPlugin({ storage: null, appLocale: 'en', localStorage });
  const select = findNode(app.render('costs'), (n) => n.props?.['data-testid'] === 'audit-center-language');
  select.props.onChange({ target: { value: 'tr' } });
  assert.equal(store.get(app.exports.LANGUAGE_LOCAL_STORAGE_KEY), 'tr');
  assert.equal(app.exports.readLanguagePref({}), 'tr');

  const throwing = {
    getItem() {
      throw new Error('blocked');
    },
    setItem() {
      throw new Error('blocked');
    },
  };
  const app2 = loadPlugin({ storage: null, appLocale: 'tr', localStorage: throwing });
  assert.ok(collectText(app2.render('costs')).join(' ').includes('Maliyetler'));
  assert.equal(app2.exports.writeLanguagePref({}, 'en'), null);
});

test('snapshot and export requests carry the resolved lang; export status is localized', async () => {
  const app = loadPlugin({ storage: { language: 'en' }, appLocale: 'tr' });
  let tree = app.render('reports');
  const query = app.env.queryCalls.at(-1);
  assert.ok(query.refetchInterval >= 15000, `refetchInterval must be >= 15000, got ${query.refetchInterval}`);
  assert.ok(
    query.queryKey.includes('work') && query.queryKey.includes(app.env.epoch) && query.queryKey.includes('en'),
    'queryKey must include the active profile, gatewayActivationEpoch and lang'
  );
  await query.queryFn();
  assert.match(app.env.restCalls.at(-1), /^\/snapshot\?.*\blang=en\b/);

  await buttonWithText(tree, 'Export as CSV').props.onClick();
  const exportCall = app.env.restCalls.find((p) => p.startsWith('/export'));
  assert.match(exportCall, /\blang=en\b/);
  assert.match(exportCall, /\bformat=csv\b/);
  assert.match(exportCall, /\bsection=all\b/);

  tree = app.render('reports', { keepState: true });
  const text = collectText(tree).join(' ');
  assert.ok(text.includes('File written and verified by reading it back: hermes-audit-work-all.csv'), text);

  // Same stored message, re-rendered after switching to Turkish.
  const select = findNode(tree, (n) => n.props?.['data-testid'] === 'audit-center-language');
  select.props.onChange({ target: { value: 'tr' } });
  const trText = collectText(app.render('reports', { keepState: true })).join(' ');
  assert.ok(trText.includes('Dosya başarıyla yazıldı ve geri okunarak doğrulandı'), trText);
});

test('English plural: a count of 1 uses the singular form', async () => {
  const mod = loadPlugin().exports;
  assert.equal(mod.t('en', 'costs.records', { n: '1', count: 1 }), '1 record');
  assert.equal(mod.t('en', 'costs.records', { n: '2', count: 2 }), '2 records');
  assert.equal(mod.t('en', 'costs.actualCount', { n: '1', count: 1 }), '1 actual cost record');
  assert.equal(mod.t('en', 'costs.estimatedCount', { n: '1', count: 1 }), '1 estimated cost record');
  assert.equal(mod.t('tr', 'costs.records', { n: '1', count: 1 }), '1 Kayıt');
});
