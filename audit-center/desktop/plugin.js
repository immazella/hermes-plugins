import {
  ROUTES_AREA,
  SIDEBAR_NAV_AREA,
  PALETTE_AREA,
  host,
  useValue,
  useQuery,
  gatewayActivationEpoch,
  useGatewayActivationEpoch,
  icons,
} from '@hermes/plugin-sdk';
import { useState, useCallback } from 'react';
import { jsx, jsxs } from 'react/jsx-runtime';

const {
  ShieldLock,
  Activity,
  Lock,
  FileText,
  Download,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  FolderOpen,
  SlidersHorizontal,
} = icons || {};

const COST_STATUS_LABELS = {
  actual: 'Gerçek (Sağlayıcı)',
  estimated: 'Tahmini (Fiyat Tablosu)',
  included: 'Abonelik Dahil (Ayrı Ücret Doğrulanmadı)',
  unknown: 'Bilinmeyen ($0 Değildir)',
};

const OUTCOME_LABELS = {
  result_returned: 'Yanıt Döndü',
  error_reported: 'Yapılandırılmış Hata',
  blocked: 'Engellendi / Durduruldu',
  no_result_recorded: 'Yanıt Kaydı Yok',
};

const APPROVAL_KIND_LABELS = {
  smart_auto: 'Akıllı Onay (Otomatik)',
  user_explicit: 'Kullanıcı Onayı (Açık)',
  withdrawn: 'Onay Geri Çekildi (Engellendi)',
  denied_or_blocked: 'Reddedildi / Engellendi',
  none_recorded: 'Kayıtlı Onay Yok',
};

function formatInt(val) {
  if (val == null || Number.isNaN(Number(val))) return '0';
  return Number(val).toLocaleString('tr-TR');
}

function formatUsd(val, status) {
  if (status === 'included') {
    return 'Abonelik Dahil (Ayrı ücret doğrulanmadı)';
  }
  if (status === 'unknown' || val == null) {
    return 'Bilinmiyor ($0 değil)';
  }
  const num = Number(val);
  if (Number.isNaN(num)) return 'Bilinmiyor';
  if (num > 0 && num < 0.0001) {
    return `$${num.toFixed(6)}`;
  }
  return `$${num.toFixed(4)}`;
}

function formatTimestamp(ts) {
  if (!ts) return '-';
  try {
    return new Date(Number(ts) * 1000).toLocaleString('tr-TR');
  } catch (_e) {
    return String(ts);
  }
}

function createBadge(text, tone) {
  const colors = {
    success: {
      bg: 'var(--ui-bg-primary)',
      fg: 'var(--ui-green)',
      border: 'var(--ui-stroke-secondary)',
    },
    warning: {
      bg: 'var(--ui-bg-secondary)',
      fg: 'var(--ui-yellow)',
      border: 'var(--ui-stroke-secondary)',
    },
    danger: {
      bg: 'var(--ui-bg-secondary)',
      fg: 'var(--ui-red)',
      border: 'var(--ui-stroke-secondary)',
    },
    neutral: {
      bg: 'var(--ui-bg-secondary)',
      fg: 'var(--ui-text-secondary)',
      border: 'var(--ui-stroke-secondary)',
    },
  };
  const style = colors[tone] || colors.neutral;
  return jsx('span', {
    style: {
      display: 'inline-block',
      padding: '2px 8px',
      borderRadius: '999px',
      fontSize: '11px',
      fontWeight: 600,
      backgroundColor: style.bg,
      color: style.fg,
      border: `1px solid ${style.border}`,
      whiteSpace: 'nowrap',
    },
    children: text,
  });
}

function statusTone(status) {
  if (status === 'actual' || status === 'result_returned' || status === 'smart_auto' || status === 'user_explicit') {
    return 'success';
  }
  if (status === 'estimated' || status === 'included') {
    return 'neutral';
  }
  if (status === 'unknown' || status === 'no_result_recorded') {
    return 'warning';
  }
  if (status === 'error_reported' || status === 'blocked' || status === 'withdrawn' || status === 'denied_or_blocked') {
    return 'danger';
  }
  return 'neutral';
}

async function fetchPluginJson(ctx, subPath) {
  if (typeof ctx?.rest === 'function') {
    return await ctx.rest(subPath);
  }
  return await host.api.getJson(`/api/plugins/audit-center${subPath}`);
}

function createAuditCenterComponent(ctx) {
  return function AuditCenterPage() {
    const [activeTab, setActiveTab] = useState('costs');
    const [days, setDays] = useState(30);
    const [sourceFilter, setSourceFilter] = useState('');
    const [modelFilter, setModelFilter] = useState('');
    const [toolFilter, setToolFilter] = useState('');
    const [costStatusFilter, setCostStatusFilter] = useState('');
    const [outcomeFilter, setOutcomeFilter] = useState('');
    const [exportSection, setExportSection] = useState('all');
    const [exportState, setExportState] = useState({
      busy: false,
      status: null,
      message: '',
      folderName: '',
      filename: '',
    });

    const rawProfile = useValue(host?.state?.profile);
    const focusedProfile = useValue(host?.state?.focusedSessionProfile);
    const activeProfile = rawProfile || focusedProfile || 'default';
    const epoch = useGatewayActivationEpoch ? useGatewayActivationEpoch() : gatewayActivationEpoch();

    const buildQueryString = useCallback(() => {
      const params = new URLSearchParams();
      params.set('days', String(days));
      params.set('limit', '150');
      if (sourceFilter) params.set('source', sourceFilter);
      if (modelFilter) params.set('model', modelFilter);
      if (toolFilter) params.set('tool_name', toolFilter);
      if (costStatusFilter) params.set('cost_status', costStatusFilter);
      if (outcomeFilter) params.set('outcome', outcomeFilter);
      return params.toString();
    }, [days, sourceFilter, modelFilter, toolFilter, costStatusFilter, outcomeFilter]);

    const snapshotQuery = useQuery({
      queryKey: [
        'audit-center',
        activeProfile,
        epoch,
        days,
        sourceFilter,
        modelFilter,
        toolFilter,
        costStatusFilter,
        outcomeFilter,
      ],
      queryFn: async () => {
        const qs = buildQueryString();
        return await fetchPluginJson(ctx, `/snapshot?${qs}`);
      },
      refetchInterval: 30000,
    });

    const handleChooseFolder = async () => {
      if (!ctx?.files?.requestFolder) return;
      const capturedEpoch = gatewayActivationEpoch();
      const capturedProfile = host?.state?.profile?.get?.() || activeProfile;
      try {
        const res = await ctx.files.requestFolder();
        if (
          gatewayActivationEpoch() !== capturedEpoch ||
          (host?.state?.profile?.get?.() || activeProfile) !== capturedProfile
        ) {
          return;
        }
        const folder = res?.folder || (res?.id ? res : null);
        if (folder) {
          setExportState((prev) => ({
            ...prev,
            folderName: folder.name || folder.path || 'Seçilen Klasör',
            status: 'info',
            message: `Dışa aktarma klasörü seçildi: ${folder.name || 'Klasör'}`,
          }));
        }
      } catch (err) {
        setExportState((prev) => ({
          ...prev,
          status: 'error',
          message: `Klasör seçimi başarısız: ${err?.message || String(err)}`,
        }));
      }
    };

    const handleExport = async (format) => {
      if (!ctx?.files) {
        setExportState({
          busy: false,
          status: 'error',
          message: 'Masaüstü dosya erişimi (ctx.files) bu ortamda kullanılamıyor.',
          folderName: '',
          filename: '',
        });
        return;
      }

      const capturedEpoch = gatewayActivationEpoch();
      const capturedProfile = host?.state?.profile?.get?.() || activeProfile;

      setExportState((prev) => ({
        ...prev,
        busy: true,
        status: 'info',
        message: `${format.toUpperCase()} raporu hazırlanıyor ve doğrulanıyor...`,
      }));

      try {
        let folder = null;
        if (typeof ctx.files.folders === 'function') {
          const existing = await ctx.files.folders();
          if (Array.isArray(existing) && existing.length > 0) {
            folder = existing[0];
          }
        }
        if (!folder && typeof ctx.files.requestFolder === 'function') {
          const reqRes = await ctx.files.requestFolder();
          if (reqRes?.ok && reqRes.folder) {
            folder = reqRes.folder;
          } else if (reqRes?.id) {
            folder = reqRes;
          }
        }
        if (!folder || !folder.id) {
          setExportState((prev) => ({
            ...prev,
            busy: false,
            status: 'warning',
            message: 'Klasör seçimi iptal edildi; dosya kaydedilmedi.',
          }));
          return;
        }

        const params = new URLSearchParams(buildQueryString());
        params.set('format', format);
        params.set('section', exportSection);

        const payload = await fetchPluginJson(ctx, `/export?${params.toString()}`);

        if (
          gatewayActivationEpoch() !== capturedEpoch ||
          (host?.state?.profile?.get?.() || activeProfile) !== capturedProfile
        ) {
          return;
        }

        const baseFilename = payload?.filename || `hermes-audit-${Date.now()}.${format}`;
        const content = String(payload?.content ?? '');

        const writeRes = await ctx.files.writeText(folder.id, baseFilename, content, { exclusive: true });
        if (writeRes && writeRes.ok === false) {
          throw new Error(writeRes.error || writeRes.reason || 'Dosya yazılamadı.');
        }
        const readRes = await ctx.files.readText(folder.id, baseFilename);
        const readBack = typeof readRes === 'string' ? readRes : (readRes?.ok ? readRes.text : '');

        if (
          gatewayActivationEpoch() !== capturedEpoch ||
          (host?.state?.profile?.get?.() || activeProfile) !== capturedProfile
        ) {
          return;
        }

        if (readBack !== content || readBack.length === 0) {
          throw new Error('Geri okuma doğrulaması başarısız oldu (içerik uyuşmazlığı).');
        }

        setExportState({
          busy: false,
          status: 'success',
          folderName: folder.name || 'Seçili Klasör',
          filename: baseFilename,
          message: `Dosya başarıyla yazıldı ve geri okunarak doğrulandı: ${baseFilename} (${formatInt(content.length)} bayt).`,
        });
      } catch (err) {
        if (
          gatewayActivationEpoch() !== capturedEpoch ||
          (host?.state?.profile?.get?.() || activeProfile) !== capturedProfile
        ) {
          return;
        }
        setExportState((prev) => ({
          ...prev,
          busy: false,
          status: 'error',
          message: `Dışa aktarma hatası: ${err?.message || String(err)}`,
        }));
      }
    };

    const data = snapshotQuery.data;
    const meta = data?.meta || {};
    const costs = data?.costs || {};
    const costSummary = costs?.summary || {};
    const operations = data?.operations || {};
    const approvals = data?.approvals || {};
    const filterOptions = data?.filter_options || { sources: [], models: [], tools: [] };

    const cardStyle = {
      backgroundColor: 'var(--ui-bg-card)',
      border: '1px solid var(--ui-stroke-secondary)',
      borderRadius: '10px',
      padding: '14px 16px',
    };

    const tableStyle = {
      width: '100%',
      borderCollapse: 'collapse',
      fontSize: '12px',
    };

    const thStyle = {
      textAlign: 'left',
      padding: '8px 10px',
      borderBottom: '1px solid var(--ui-stroke-secondary)',
      color: 'var(--ui-text-secondary)',
      fontWeight: 600,
      whiteSpace: 'nowrap',
    };

    const tdStyle = {
      padding: '8px 10px',
      borderBottom: '1px solid var(--ui-stroke-secondary)',
      color: 'var(--ui-text-primary)',
      verticalAlign: 'top',
    };

    const renderCostsTab = () => {
      const recon = costs?.reconciliation || {};
      return jsxs('div', {
        style: { display: 'flex', flexDirection: 'column', gap: '16px' },
        children: [
          jsxs('div', {
            style: {
              ...cardStyle,
              backgroundColor: 'var(--ui-bg-secondary)',
              display: 'flex',
              flexDirection: 'column',
              gap: '6px',
            },
            children: [
              jsx('div', {
                style: { fontWeight: 600, fontSize: '13px', color: 'var(--ui-text-primary)' },
                children: 'Zaman Seçimi ve Maliyet Doğruluk Bildirimi',
              }),
              jsx('div', {
                style: { fontSize: '12px', color: 'var(--ui-text-secondary)' },
                children:
                  meta.time_semantics_notice_tr ||
                  'Zaman filtresi oturumları başlangıç zamanına (started_at) göre seçer ve seçilen oturumların yaşam boyu kullanım toplamlarını gösterir.',
              }),
              jsxs('div', {
                style: { fontSize: '12px', color: 'var(--ui-text-secondary)' },
                children: [
                  'Not: ',
                  jsx('strong', { children: 'Akıl Yürütme (Reasoning) tokenları' }),
                  ' ayrı raporlanır; Çıktı (Output) veya Toplam (Total) token sayılarına ',
                  jsx('strong', { children: 'eklenmez' }),
                  '. Bilinmeyen (Unknown) maliyet sıfır ($0) değildir; Abonelik Dahil (Included) kullanım ise ayrı fatura/ücret doğrulaması anlamına gelmez. ',
                  `Çift sayım önleme mutabakatı: ${formatInt(recon.deduplicated_sessions_count)} oturum tekilleştirildi, `,
                  `${formatInt(recon.sessions_with_residual_count)} oturumda fark (residual) eklendi, `,
                  `${formatInt(recon.sessions_without_smu_count)} oturum doğrudan oturum tablosundan okundu.`,
                ],
              }),
            ],
          }),

          jsxs('div', {
            style: {
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
              gap: '12px',
            },
            children: [
              jsxs('div', {
                style: cardStyle,
                children: [
                  jsx('div', { style: { fontSize: '11px', color: 'var(--ui-text-secondary)' }, children: 'Gerçek Maliyet (Sağlayıcı)' }),
                  jsx('div', {
                    style: { fontSize: '20px', fontWeight: 700, marginTop: '4px', color: 'var(--ui-text-primary)' },
                    children: formatUsd(costSummary.actual_cost_usd || 0, 'actual'),
                  }),
                  jsx('div', {
                    style: { fontSize: '11px', color: 'var(--ui-text-secondary)', marginTop: '4px' },
                    children: `${formatInt(costSummary.status_counts?.actual || 0)} gerçek maliyet kaydı`,
                  }),
                ],
              }),
              jsxs('div', {
                style: cardStyle,
                children: [
                  jsx('div', { style: { fontSize: '11px', color: 'var(--ui-text-secondary)' }, children: 'Tahmini Maliyet (Statik Tablo)' }),
                  jsx('div', {
                    style: { fontSize: '20px', fontWeight: 700, marginTop: '4px', color: 'var(--ui-text-primary)' },
                    children: formatUsd(costSummary.estimated_cost_usd || 0, 'estimated'),
                  }),
                  jsx('div', {
                    style: { fontSize: '11px', color: 'var(--ui-text-secondary)', marginTop: '4px' },
                    children: `${formatInt(costSummary.status_counts?.estimated || 0)} tahmini maliyet kaydı${
                      costSummary.conflict_slice_count
                        ? ` (${formatInt(costSummary.conflict_slice_count)} abonelik/maliyet çakışması korundu)`
                        : ''
                    }`,
                  }),
                ],
              }),
              jsxs('div', {
                style: cardStyle,
                children: [
                  jsx('div', { style: { fontSize: '11px', color: 'var(--ui-text-secondary)' }, children: 'Bilinmeyen Maliyet Kayıtları' }),
                  jsx('div', {
                    style: { fontSize: '20px', fontWeight: 700, marginTop: '4px', color: 'var(--ui-yellow)' },
                    children: `${formatInt(costSummary.status_counts?.unknown || 0)} Kayıt`,
                  }),
                  jsx('div', {
                    style: { fontSize: '11px', color: 'var(--ui-text-secondary)', marginTop: '4px' },
                    children: `${formatInt(costSummary.unknown_tokens || 0)} token (Fiyatlandırılamadı, $0 değildir)`,
                  }),
                ],
              }),
              jsxs('div', {
                style: cardStyle,
                children: [
                  jsx('div', { style: { fontSize: '11px', color: 'var(--ui-text-secondary)' }, children: 'Abonelik Dahil Kullanım' }),
                  jsx('div', {
                    style: { fontSize: '20px', fontWeight: 700, marginTop: '4px', color: 'var(--ui-text-primary)' },
                    children: `${formatInt(costSummary.status_counts?.included || 0)} Kayıt`,
                  }),
                  jsx('div', {
                    style: { fontSize: '11px', color: 'var(--ui-text-secondary)', marginTop: '4px' },
                    children: `${formatInt(costSummary.included_tokens || 0)} token (Ayrı ücret doğrulanmadı)`,
                  }),
                ],
              }),
            ],
          }),

          jsxs('div', {
            style: {
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
              gap: '10px',
            },
            children: [
              jsxs('div', {
                style: cardStyle,
                children: [
                  jsx('div', { style: { fontSize: '11px', color: 'var(--ui-text-secondary)' }, children: 'Girdi (Input) Token' }),
                  jsx('div', { style: { fontSize: '16px', fontWeight: 700 }, children: formatInt(costSummary.input_tokens) }),
                ],
              }),
              jsxs('div', {
                style: cardStyle,
                children: [
                  jsx('div', { style: { fontSize: '11px', color: 'var(--ui-text-secondary)' }, children: 'Çıktı (Output) Token' }),
                  jsx('div', { style: { fontSize: '16px', fontWeight: 700 }, children: formatInt(costSummary.output_tokens) }),
                ],
              }),
              jsxs('div', {
                style: cardStyle,
                children: [
                  jsx('div', { style: { fontSize: '11px', color: 'var(--ui-text-secondary)' }, children: 'Önbellek Okuma (Cache Read)' }),
                  jsx('div', { style: { fontSize: '16px', fontWeight: 700 }, children: formatInt(costSummary.cache_read_tokens) }),
                ],
              }),
              jsxs('div', {
                style: cardStyle,
                children: [
                  jsx('div', { style: { fontSize: '11px', color: 'var(--ui-text-secondary)' }, children: 'Önbellek Yazma (Cache Write)' }),
                  jsx('div', { style: { fontSize: '16px', fontWeight: 700 }, children: formatInt(costSummary.cache_write_tokens) }),
                ],
              }),
              jsxs('div', {
                style: cardStyle,
                children: [
                  jsx('div', { style: { fontSize: '11px', color: 'var(--ui-text-secondary)' }, children: 'Toplam Token (Reasoning Hariç)' }),
                  jsx('div', { style: { fontSize: '16px', fontWeight: 700 }, children: formatInt(costSummary.total_tokens) }),
                ],
              }),
              jsxs('div', {
                style: cardStyle,
                children: [
                  jsx('div', { style: { fontSize: '11px', color: 'var(--ui-text-secondary)' }, children: 'Akıl Yürütme (Reasoning - Ayrı)' }),
                  jsx('div', { style: { fontSize: '16px', fontWeight: 700 }, children: formatInt(costSummary.reasoning_tokens) }),
                ],
              }),
            ],
          }),

          jsxs('div', {
            style: cardStyle,
            children: [
              jsx('h3', {
                style: { margin: '0 0 10px 0', fontSize: '14px', fontWeight: 600 },
                children: 'Modele Göre Maliyet ve Token Dağılımı',
              }),
              (costs.by_model || []).length === 0
                ? jsx('div', { style: { color: 'var(--ui-text-secondary)', fontSize: '12px' }, children: 'Seçili filtreler için model kullanım kaydı bulunamadı.' })
                : jsx('div', {
                    style: { overflowX: 'auto' },
                    children: jsxs('table', {
                      style: tableStyle,
                      children: [
                        jsx('thead', {
                          children: jsxs('tr', {
                            children: [
                              jsx('th', { style: thStyle, children: 'Model' }),
                              jsx('th', { style: thStyle, children: 'Sağlayıcı' }),
                              jsx('th', { style: thStyle, children: 'API Çağrısı' }),
                              jsx('th', { style: thStyle, children: 'Girdi' }),
                              jsx('th', { style: thStyle, children: 'Çıktı' }),
                              jsx('th', { style: thStyle, children: 'Önbellek (O/Y)' }),
                              jsx('th', { style: thStyle, children: 'Toplam Token' }),
                              jsx('th', { style: thStyle, children: 'Reasoning (Ayrı)' }),
                              jsx('th', { style: thStyle, children: 'Maliyet Durumu' }),
                              jsx('th', { style: thStyle, children: 'Gerçek / Tahmini USD' }),
                            ],
                          }),
                        }),
                        jsx('tbody', {
                          children: (costs.by_model || []).map((row, idx) =>
                            jsxs(
                              'tr',
                              {
                                children: [
                                  jsx('td', { style: tdStyle, children: row.model }),
                                  jsx('td', { style: tdStyle, children: row.billing_provider }),
                                  jsx('td', { style: tdStyle, children: formatInt(row.api_call_count) }),
                                  jsx('td', { style: tdStyle, children: formatInt(row.input_tokens) }),
                                  jsx('td', { style: tdStyle, children: formatInt(row.output_tokens) }),
                                  jsx('td', {
                                    style: tdStyle,
                                    children: `${formatInt(row.cache_read_tokens)} / ${formatInt(row.cache_write_tokens)}`,
                                  }),
                                  jsx('td', { style: tdStyle, children: formatInt(row.total_tokens) }),
                                  jsx('td', { style: tdStyle, children: formatInt(row.reasoning_tokens) }),
                                  jsx('td', {
                                    style: tdStyle,
                                    children: createBadge(
                                      COST_STATUS_LABELS[row.cost_status] || row.cost_status,
                                      statusTone(row.cost_status)
                                    ),
                                  }),
                                  jsx('td', {
                                    style: tdStyle,
                                    children:
                                      row.cost_status === 'unknown'
                                        ? 'Bilinmiyor ($0 değil)'
                                        : row.cost_status === 'included' &&
                                          !(row.actual_cost_usd > 0) &&
                                          !(row.estimated_cost_usd > 0)
                                        ? 'Abonelik Dahil (Ayrı ücret doğrulanmadı)'
                                        : `${formatUsd(row.actual_cost_usd, 'actual')} / ${formatUsd(row.estimated_cost_usd, 'estimated')}`,
                                  }),
                                ],
                              },
                              `${row.model}-${row.billing_provider}-${idx}`
                            )
                          ),
                        }),
                      ],
                    }),
                  }),
            ],
          }),

          jsxs('div', {
            style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '12px' },
            children: [
              jsxs('div', {
                style: cardStyle,
                children: [
                  jsx('h3', {
                    style: { margin: '0 0 10px 0', fontSize: '14px', fontWeight: 600 },
                    children: 'Sağlayıcıya Göre Dağılım',
                  }),
                  (costs.by_provider || []).length === 0
                    ? jsx('div', { style: { color: 'var(--ui-text-secondary)', fontSize: '12px' }, children: 'Kayıt yok.' })
                    : jsx('table', {
                        style: tableStyle,
                        children: [
                          jsx('thead', {
                            children: jsxs('tr', {
                              children: [
                                jsx('th', { style: thStyle, children: 'Sağlayıcı' }),
                                jsx('th', { style: thStyle, children: 'Ücretlendirme Modu' }),
                                jsx('th', { style: thStyle, children: 'Toplam Token' }),
                                jsx('th', { style: thStyle, children: 'Reasoning' }),
                                jsx('th', { style: thStyle, children: 'Bilinmeyen Kayıt' }),
                              ],
                            }),
                          }),
                          jsx('tbody', {
                            children: (costs.by_provider || []).map((row, idx) =>
                              jsxs(
                                'tr',
                                {
                                  children: [
                                    jsx('td', { style: tdStyle, children: row.billing_provider }),
                                    jsx('td', { style: tdStyle, children: row.billing_mode }),
                                    jsx('td', { style: tdStyle, children: formatInt(row.total_tokens) }),
                                    jsx('td', { style: tdStyle, children: formatInt(row.reasoning_tokens) }),
                                    jsx('td', { style: tdStyle, children: formatInt(row.unknown_slice_count) }),
                                  ],
                                },
                                `prov-${idx}`
                              )
                            ),
                          }),
                        ],
                      }),
                ],
              }),
              jsxs('div', {
                style: cardStyle,
                children: [
                  jsx('h3', {
                    style: { margin: '0 0 10px 0', fontSize: '14px', fontWeight: 600 },
                    children: 'Göreve (Task) Göre Dağılım',
                  }),
                  (costs.by_task || []).length === 0
                    ? jsx('div', { style: { color: 'var(--ui-text-secondary)', fontSize: '12px' }, children: 'Kayıt yok.' })
                    : jsx('table', {
                        style: tableStyle,
                        children: [
                          jsx('thead', {
                            children: jsxs('tr', {
                              children: [
                                jsx('th', { style: thStyle, children: 'Görev (Task)' }),
                                jsx('th', { style: thStyle, children: 'API Çağrısı' }),
                                jsx('th', { style: thStyle, children: 'Toplam Token' }),
                                jsx('th', { style: thStyle, children: 'Reasoning' }),
                                jsx('th', { style: thStyle, children: 'Bilinmeyen Kayıt' }),
                              ],
                            }),
                          }),
                          jsx('tbody', {
                            children: (costs.by_task || []).map((row, idx) =>
                              jsxs(
                                'tr',
                                {
                                  children: [
                                    jsx('td', { style: tdStyle, children: row.task }),
                                    jsx('td', { style: tdStyle, children: formatInt(row.api_call_count) }),
                                    jsx('td', { style: tdStyle, children: formatInt(row.total_tokens) }),
                                    jsx('td', { style: tdStyle, children: formatInt(row.reasoning_tokens) }),
                                    jsx('td', { style: tdStyle, children: formatInt(row.unknown_slice_count) }),
                                  ],
                                },
                                `task-${idx}`
                              )
                            ),
                          }),
                        ],
                      }),
                ],
              }),
            ],
          }),

          jsxs('div', {
            style: cardStyle,
            children: [
              jsx('h3', {
                style: { margin: '0 0 10px 0', fontSize: '14px', fontWeight: 600 },
                children: 'Oturum Bazlı Maliyet ve Token Özeti',
              }),
              (costs.by_session || []).length === 0
                ? jsx('div', { style: { color: 'var(--ui-text-secondary)', fontSize: '12px' }, children: 'Oturum kaydı bulunamadı.' })
                : jsx('div', {
                    style: { overflowX: 'auto' },
                    children: jsxs('table', {
                      style: tableStyle,
                      children: [
                        jsx('thead', {
                          children: jsxs('tr', {
                            children: [
                              jsx('th', { style: thStyle, children: 'Oturum ID' }),
                              jsx('th', { style: thStyle, children: 'Kaynak' }),
                              jsx('th', { style: thStyle, children: 'Model' }),
                              jsx('th', { style: thStyle, children: 'Başlangıç' }),
                              jsx('th', { style: thStyle, children: 'Girdi / Çıktı' }),
                              jsx('th', { style: thStyle, children: 'Toplam Token' }),
                              jsx('th', { style: thStyle, children: 'Reasoning' }),
                              jsx('th', { style: thStyle, children: 'Maliyet Durumu' }),
                              jsx('th', { style: thStyle, children: 'Maliyet (USD)' }),
                              jsx('th', { style: thStyle, children: 'Veri Kaynağı' }),
                            ],
                          }),
                        }),
                        jsx('tbody', {
                          children: (costs.by_session || []).map((row) =>
                            jsxs(
                              'tr',
                              {
                                children: [
                                  jsx('td', { style: tdStyle, children: row.session_id }),
                                  jsx('td', { style: tdStyle, children: row.source }),
                                  jsx('td', { style: tdStyle, children: row.model }),
                                  jsx('td', { style: tdStyle, children: formatTimestamp(row.started_at) }),
                                  jsx('td', {
                                    style: tdStyle,
                                    children: `${formatInt(row.input_tokens)} / ${formatInt(row.output_tokens)}`,
                                  }),
                                  jsx('td', { style: tdStyle, children: formatInt(row.total_tokens) }),
                                  jsx('td', { style: tdStyle, children: formatInt(row.reasoning_tokens) }),
                                  jsx('td', {
                                    style: tdStyle,
                                    children: createBadge(
                                      COST_STATUS_LABELS[row.cost_status] || row.cost_status,
                                      statusTone(row.cost_status)
                                    ),
                                  }),
                                  jsx('td', {
                                    style: tdStyle,
                                    children: formatUsd(row.display_cost_usd, row.cost_status),
                                  }),
                                  jsx('td', { style: tdStyle, children: row.record_origin }),
                                ],
                              },
                              row.session_id
                            )
                          ),
                        }),
                      ],
                    }),
                  }),
            ],
          }),
        ],
      });
    };

    const renderOperationsTab = () => {
      const items = operations?.items || [];
      return jsxs('div', {
        style: { display: 'flex', flexDirection: 'column', gap: '16px' },
        children: [
          jsxs('div', {
            style: {
              ...cardStyle,
              backgroundColor: 'var(--ui-bg-secondary)',
              display: 'flex',
              flexDirection: 'column',
              gap: '4px',
            },
            children: [
              jsx('div', {
                style: { fontWeight: 600, fontSize: '13px', color: 'var(--ui-text-primary)' },
                children: 'İşlem Kanıtı ve Gizlilik Sınırı',
              }),
              jsx('div', {
                style: { fontSize: '12px', color: 'var(--ui-text-secondary)' },
                children:
                  operations.side_effect_notice_tr ||
                  'Araç yanıtı kaydedildi; harici yan etkinin gerçekleştiği yalnızca yanıt varlığıyla kanıtlanamaz.',
              }),
              jsx('div', {
                style: { fontSize: '12px', color: 'var(--ui-text-secondary)' },
                children:
                  'Gizlilik koruması öncelikle ham mesaj metinleri, araç argümanları ve komut çıktılarının tamamen hariç tutulması (izinli alan listesi) ile sağlanır; kısa üstveri alanlarında ise agent.redact ve desen temizliği ek savunma katmanı olarak uygulanır.',
              }),
            ],
          }),

          jsxs('div', {
            style: cardStyle,
            children: [
              jsxs('div', {
                style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' },
                children: [
                  jsx('h3', {
                    style: { margin: 0, fontSize: '14px', fontWeight: 600 },
                    children: `Araç İşlem Geçmişi (Toplam: ${formatInt(operations.total_count || items.length)})`,
                  }),
                ],
              }),
              items.length === 0
                ? jsx('div', {
                    style: { color: 'var(--ui-text-secondary)', fontSize: '12px' },
                    children: 'Seçili filtreler için araç işlemi bulunamadı.',
                  })
                : jsx('div', {
                    style: { overflowX: 'auto' },
                    children: jsxs('table', {
                      style: tableStyle,
                      children: [
                        jsx('thead', {
                          children: jsxs('tr', {
                            children: [
                              jsx('th', { style: thStyle, children: 'Zaman' }),
                              jsx('th', { style: thStyle, children: 'Oturum ID' }),
                              jsx('th', { style: thStyle, children: 'Kaynak' }),
                              jsx('th', { style: thStyle, children: 'Araç (Tool)' }),
                              jsx('th', { style: thStyle, children: 'Etki Durumu (Disposition)' }),
                              jsx('th', { style: thStyle, children: 'Yapılandırılmış Sonuç' }),
                              jsx('th', { style: thStyle, children: 'Çıkış Kodu' }),
                              jsx('th', { style: thStyle, children: 'Onay Kanıtı' }),
                            ],
                          }),
                        }),
                        jsx('tbody', {
                          children: items.map((op) =>
                            jsxs(
                              'tr',
                              {
                                children: [
                                  jsx('td', { style: tdStyle, children: formatTimestamp(op.timestamp) }),
                                  jsx('td', { style: tdStyle, children: op.session_id }),
                                  jsx('td', { style: tdStyle, children: op.source }),
                                  jsx('td', { style: { ...tdStyle, fontWeight: 600 }, children: op.tool_name }),
                                  jsx('td', { style: tdStyle, children: op.effect_disposition }),
                                  jsx('td', {
                                    style: tdStyle,
                                    children: createBadge(
                                      OUTCOME_LABELS[op.outcome] || op.outcome,
                                      statusTone(op.outcome)
                                    ),
                                  }),
                                  jsx('td', {
                                    style: tdStyle,
                                    children: op.exit_code != null ? String(op.exit_code) : '-',
                                  }),
                                  jsx('td', {
                                    style: tdStyle,
                                    children: createBadge(
                                      APPROVAL_KIND_LABELS[op.approval_kind] || op.approval_kind,
                                      statusTone(op.approval_kind)
                                    ),
                                  }),
                                ],
                              },
                              op.operation_id
                            )
                          ),
                        }),
                      ],
                    }),
                  }),
            ],
          }),
        ],
      });
    };

    const renderApprovalsTab = () => {
      const policy = approvals?.policy_snapshot || {};
      const policyUnavailable = policy.available === false || policy.status === 'unavailable';
      const appSummary = approvals?.summary || {};
      const events = approvals?.events || [];
      const gaps = approvals?.evidence_gaps || {};

      return jsxs('div', {
        style: { display: 'flex', flexDirection: 'column', gap: '16px' },
        children: [
          jsxs('div', {
            style: {
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
              gap: '12px',
            },
            children: [
              jsxs('div', {
                style: cardStyle,
                children: [
                  jsx('div', { style: { fontSize: '11px', color: 'var(--ui-text-secondary)' }, children: 'Onay Modu (Aktif Politika)' }),
                  jsx('div', {
                    style: {
                      fontSize: '18px',
                      fontWeight: 700,
                      marginTop: '4px',
                      color: policyUnavailable ? 'var(--ui-yellow)' : 'var(--ui-text-primary)',
                    },
                    children: policyUnavailable
                      ? 'MEVCUT DEĞİL'
                      : String(policy.approval_mode || 'manual').toUpperCase(),
                  }),
                  jsx('div', {
                    style: { fontSize: '11px', color: 'var(--ui-text-secondary)', marginTop: '4px' },
                    children: policyUnavailable
                      ? policy.status_tr || 'Mevcut değil (Yapılandırma okunamadı)'
                      : policy.smart_approval_enabled
                      ? 'Akıllı onay (smart) etkin'
                      : 'Manuel / standart mod',
                  }),
                ],
              }),
              jsxs('div', {
                style: cardStyle,
                children: [
                  jsx('div', { style: { fontSize: '11px', color: 'var(--ui-text-secondary)' }, children: 'Akıllı Otomatik Onaylar' }),
                  jsx('div', {
                    style: { fontSize: '18px', fontWeight: 700, marginTop: '4px' },
                    children: formatInt(appSummary.smart_auto_count),
                  }),
                  jsx('div', { style: { fontSize: '11px', color: 'var(--ui-text-secondary)', marginTop: '4px' }, children: 'Yapılandırılmış terminal kanıtı' }),
                ],
              }),
              jsxs('div', {
                style: cardStyle,
                children: [
                  jsx('div', { style: { fontSize: '11px', color: 'var(--ui-text-secondary)' }, children: 'Açık Kullanıcı Onayları' }),
                  jsx('div', {
                    style: { fontSize: '18px', fontWeight: 700, marginTop: '4px' },
                    children: formatInt(appSummary.user_explicit_count),
                  }),
                  jsx('div', { style: { fontSize: '11px', color: 'var(--ui-text-secondary)', marginTop: '4px' }, children: 'Kullanıcı tarafından onaylanan' }),
                ],
              }),
              jsxs('div', {
                style: cardStyle,
                children: [
                  jsx('div', { style: { fontSize: '11px', color: 'var(--ui-text-secondary)' }, children: 'Geri Çekilen / Engellenen' }),
                  jsx('div', {
                    style: { fontSize: '18px', fontWeight: 700, marginTop: '4px', color: 'var(--ui-red)' },
                    children: formatInt((appSummary.withdrawn_count || 0) + (appSummary.denied_or_blocked_count || 0)),
                  }),
                  jsx('div', { style: { fontSize: '11px', color: 'var(--ui-text-secondary)', marginTop: '4px' }, children: 'Çalıştırma öncesi durdurulan' }),
                ],
              }),
            ],
          }),

          jsxs('div', {
            style: cardStyle,
            children: [
              jsx('h3', {
                style: { margin: '0 0 10px 0', fontSize: '14px', fontWeight: 600 },
                children: 'Salt-Okunur Güvenlik ve Yetki Politikası Özeti (İzinli Alanlar)',
              }),
              policyUnavailable
                ? jsx('div', {
                    style: { fontSize: '12px', color: 'var(--ui-yellow)' },
                    children:
                      policy.status_tr ||
                      'Mevcut değil (Yapılandırma okunamadı — varsayılan güvenlik değerleri varsayılmaz).',
                  })
                : jsx('table', {
                    style: tableStyle,
                    children: [
                      jsx('thead', {
                        children: jsxs('tr', {
                          children: [
                            jsx('th', { style: thStyle, children: 'Politika Ayarı' }),
                            jsx('th', { style: thStyle, children: 'Değer / Durum' }),
                          ],
                        }),
                      }),
                      jsxs('tbody', {
                        children: [
                          jsxs('tr', {
                            children: [
                              jsx('td', { style: tdStyle, children: 'Onay Modu (approvals.mode)' }),
                              jsx('td', { style: tdStyle, children: String(policy.approval_mode || 'manual') }),
                            ],
                          }),
                          jsxs('tr', {
                            children: [
                              jsx('td', { style: tdStyle, children: 'Yönetici Komut Politikası / Çalıştırma İzni Politikası' }),
                              jsx('td', { style: tdStyle, children: `${policy.sudo_action || 'ask'} / ${policy.chmod_x_action || 'ask'}` }),
                            ],
                          }),
                          jsxs('tr', {
                            children: [
                              jsx('td', { style: tdStyle, children: 'Tirith Güvenlik Denetimi (tirith_enabled / fail_open)' }),
                              jsx('td', {
                                style: tdStyle,
                                children: `${policy.tirith_enabled ? 'Etkin' : 'Devre Dışı'} (Fail-open: ${policy.tirith_fail_open ? 'Evet' : 'Hayır'})`,
                              }),
                            ],
                          }),
                          jsxs('tr', {
                            children: [
                              jsx('td', { style: tdStyle, children: 'Web Sitesi Engelleme Listesi (Alan Adı / Paylaşılan Dosya Sayısı)' }),
                              jsx('td', {
                                style: tdStyle,
                                children: `${policy.website_blocklist_enabled ? 'Etkin' : 'Devre Dışı'} (${formatInt(policy.website_blocklist_domain_count)} alan adı, ${formatInt(policy.website_blocklist_shared_files_count)} dosya)`,
                              }),
                            ],
                          }),
                          jsxs('tr', {
                            children: [
                              jsx('td', { style: tdStyle, children: 'PII Maskeleme (security.redact_pii)' }),
                              jsx('td', { style: tdStyle, children: policy.redact_pii_logs ? 'Etkin' : 'Devre Dışı' }),
                            ],
                          }),
                          jsxs('tr', {
                            children: [
                              jsx('td', { style: tdStyle, children: 'Terminal Arka Ucu ve Konteyner Ağı' }),
                              jsx('td', {
                                style: tdStyle,
                                children: `${policy.terminal_backend || 'local'} (Ağ: ${policy.container_network_enabled ? 'Açık' : 'Kapalı'})`,
                              }),
                            ],
                          }),
                          jsxs('tr', {
                            children: [
                              jsx('td', { style: tdStyle, children: 'Etkin Eklenti / Devre Dışı Eklenti / MCP Sunucu Sayısı' }),
                              jsx('td', {
                                style: tdStyle,
                                children: `${formatInt(policy.enabled_plugins_count)} etkin / ${formatInt(policy.disabled_plugins_count)} devre dışı / ${formatInt(policy.mcp_servers_count)} MCP`,
                              }),
                            ],
                          }),
                        ],
                      }),
                    ],
                  }),
            ],
          }),

          jsxs('div', {
            style: cardStyle,
            children: [
              jsx('h3', {
                style: { margin: '0 0 10px 0', fontSize: '14px', fontWeight: 600 },
                children: 'Kanıt Boşlukları ve Mimari Sınırlamalar (Üretilmeyen / Mevcut Olmayan Kayıtlar)',
              }),
              jsx('div', {
                style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '10px' },
                children: Object.entries(gaps).map(([key, item]) =>
                  jsxs(
                    'div',
                    {
                      style: {
                        padding: '10px 12px',
                        borderRadius: '8px',
                        backgroundColor: 'var(--ui-bg-secondary)',
                        border: '1px solid var(--ui-stroke-secondary)',
                      },
                      children: [
                        jsxs('div', {
                          style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' },
                          children: [
                            jsx('span', { style: { fontWeight: 600, fontSize: '12px' }, children: key }),
                            createBadge(item.status_tr || 'Mevcut değil', 'warning'),
                          ],
                        }),
                        jsx('div', { style: { fontSize: '11px', color: 'var(--ui-text-secondary)' }, children: item.detail_tr }),
                      ],
                    },
                    key
                  )
                ),
              }),
            ],
          }),

          jsxs('div', {
            style: cardStyle,
            children: [
              jsx('h3', {
                style: { margin: '0 0 10px 0', fontSize: '14px', fontWeight: 600 },
                children: 'Geçmiş Yapılandırılmış Onay ve Engelleme Kayıtları',
              }),
              events.length === 0
                ? jsx('div', {
                    style: { color: 'var(--ui-text-secondary)', fontSize: '12px' },
                    children: 'Seçili zaman aralığında yapılandırılmış onay veya engelleme kaydı bulunamadı.',
                  })
                : jsx('div', {
                    style: { overflowX: 'auto' },
                    children: jsxs('table', {
                      style: tableStyle,
                      children: [
                        jsx('thead', {
                          children: jsxs('tr', {
                            children: [
                              jsx('th', { style: thStyle, children: 'Zaman' }),
                              jsx('th', { style: thStyle, children: 'Oturum ID' }),
                              jsx('th', { style: thStyle, children: 'Araç' }),
                              jsx('th', { style: thStyle, children: 'Onay Türü' }),
                              jsx('th', { style: thStyle, children: 'Karar' }),
                              jsx('th', { style: thStyle, children: 'Aktör Kanıtı' }),
                              jsx('th', { style: thStyle, children: 'İşlem Sonucu' }),
                            ],
                          }),
                        }),
                        jsx('tbody', {
                          children: events.map((ev) =>
                            jsxs(
                              'tr',
                              {
                                children: [
                                  jsx('td', { style: tdStyle, children: formatTimestamp(ev.timestamp) }),
                                  jsx('td', { style: tdStyle, children: ev.session_id }),
                                  jsx('td', { style: tdStyle, children: ev.tool_name }),
                                  jsx('td', {
                                    style: tdStyle,
                                    children: createBadge(
                                      APPROVAL_KIND_LABELS[ev.approval_kind] || ev.approval_kind,
                                      statusTone(ev.approval_kind)
                                    ),
                                  }),
                                  jsx('td', { style: tdStyle, children: ev.approval_decision }),
                                  jsx('td', { style: tdStyle, children: ev.approval_actor }),
                                  jsx('td', {
                                    style: tdStyle,
                                    children: createBadge(
                                      OUTCOME_LABELS[ev.outcome] || ev.outcome,
                                      statusTone(ev.outcome)
                                    ),
                                  }),
                                ],
                              },
                              ev.operation_id
                            )
                          ),
                        }),
                      ],
                    }),
                  }),
            ],
          }),
        ],
      });
    };

    const renderReportsTab = () => {
      return jsxs('div', {
        style: { display: 'flex', flexDirection: 'column', gap: '16px' },
        children: [
          jsxs('div', {
            style: cardStyle,
            children: [
              jsx('h3', {
                style: { margin: '0 0 8px 0', fontSize: '14px', fontWeight: 600 },
                children: 'Denetim Raporu Dışa Aktarma (JSON ve CSV)',
              }),
              jsx('p', {
                style: { margin: '0 0 12px 0', fontSize: '12px', color: 'var(--ui-text-secondary)' },
                children:
                  'Dışa aktarılan raporlar yalnızca izin verilen (allowlisted) üstveri sütunlarını içerir; ham istemler (prompts), mesaj içerikleri ve araç argümanları/çıktıları tamamen hariç tutulur. Kısa üstveri dizgilerinde agent.redact(force=True, redact_url_credentials=True) ve desen temizliği ek savunma katmanı olarak çalışır. CSV hücreleri formül enjeksiyonuna (=, +, -, @, sekme, satır başı) karşı otomatik olarak etkisizleştirilir.',
              }),
              jsxs('div', {
                style: { display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center', marginBottom: '12px' },
                children: [
                  jsxs('label', {
                    style: { fontSize: '12px', display: 'flex', alignItems: 'center', gap: '6px' },
                    children: [
                      'Kapsam:',
                      jsxs('select', {
                        value: exportSection,
                        onChange: (e) => setExportSection(e.target?.value || 'all'),
                        style: {
                          padding: '6px 10px',
                          borderRadius: '6px',
                          border: '1px solid var(--ui-stroke-secondary)',
                          backgroundColor: 'var(--ui-bg-secondary)',
                          color: 'var(--ui-text-primary)',
                          fontSize: '12px',
                        },
                        children: [
                          jsx('option', { value: 'all', children: 'Tümü (Maliyetler + İşlemler + Onaylar)' }),
                          jsx('option', { value: 'costs', children: 'Yalnızca Maliyetler' }),
                          jsx('option', { value: 'operations', children: 'Yalnızca İşlem Geçmişi' }),
                          jsx('option', { value: 'approvals', children: 'Yalnızca Yetkiler ve Onaylar' }),
                        ],
                      }),
                    ],
                  }),
                  jsxs('button', {
                    type: 'button',
                    onClick: handleChooseFolder,
                    style: {
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      padding: '6px 12px',
                      borderRadius: '6px',
                      border: '1px solid var(--ui-stroke-secondary)',
                      backgroundColor: 'var(--ui-bg-secondary)',
                      color: 'var(--ui-text-primary)',
                      cursor: 'pointer',
                      fontSize: '12px',
                    },
                    children: [
                      FolderOpen ? jsx(FolderOpen, { size: 14 }) : null,
                      'Klasör Seç',
                    ],
                  }),
                  jsxs('button', {
                    type: 'button',
                    disabled: exportState.busy,
                    onClick: () => handleExport('json'),
                    style: {
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      padding: '6px 12px',
                      borderRadius: '6px',
                      border: '1px solid var(--ui-stroke-secondary)',
                      backgroundColor: 'var(--ui-accent)',
                      color: 'var(--ui-surface-background)',
                      cursor: exportState.busy ? 'not-allowed' : 'pointer',
                      fontSize: '12px',
                      fontWeight: 600,
                    },
                    children: [
                      Download ? jsx(Download, { size: 14 }) : null,
                      'JSON Olarak Dışa Aktar',
                    ],
                  }),
                  jsxs('button', {
                    type: 'button',
                    disabled: exportState.busy,
                    onClick: () => handleExport('csv'),
                    style: {
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      padding: '6px 12px',
                      borderRadius: '6px',
                      border: '1px solid var(--ui-stroke-secondary)',
                      backgroundColor: 'var(--ui-bg-secondary)',
                      color: 'var(--ui-text-primary)',
                      cursor: exportState.busy ? 'not-allowed' : 'pointer',
                      fontSize: '12px',
                      fontWeight: 600,
                    },
                    children: [
                      Download ? jsx(Download, { size: 14 }) : null,
                      'CSV Olarak Dışa Aktar',
                    ],
                  }),
                ],
              }),
              exportState.message
                ? jsx('div', {
                    style: {
                      padding: '10px 12px',
                      borderRadius: '8px',
                      backgroundColor: 'var(--ui-bg-secondary)',
                      border: '1px solid var(--ui-stroke-secondary)',
                      fontSize: '12px',
                      color:
                        exportState.status === 'error'
                          ? 'var(--ui-red)'
                          : exportState.status === 'success'
                          ? 'var(--ui-green)'
                          : 'var(--ui-text-primary)',
                    },
                    children: exportState.message,
                  })
                : null,
            ],
          }),

          jsxs('div', {
            style: { ...cardStyle, backgroundColor: 'var(--ui-bg-secondary)' },
            children: [
              jsx('div', {
                style: { fontWeight: 600, fontSize: '13px', marginBottom: '4px' },
                children: 'PDF Dışa Aktarma Durumu (v1 Kapsam Notu)',
              }),
              jsx('div', {
                style: { fontSize: '12px', color: 'var(--ui-text-secondary)' },
                children:
                  'PDF rapor üretimi Denetim Merkezi v1 sürümünde mevcut değildir (ertelenmiştir). Denetim bütünlüğü ve geri okuma doğrulaması için yalnızca yapılandırılmış JSON ve formül korumalı CSV dışa aktarımları sunulmaktadır.',
              }),
            ],
          }),
        ],
      });
    };

    const selectStyle = {
      padding: '5px 8px',
      borderRadius: '6px',
      border: '1px solid var(--ui-stroke-secondary)',
      backgroundColor: 'var(--ui-bg-secondary)',
      color: 'var(--ui-text-primary)',
      fontSize: '12px',
    };

    return jsxs('div', {
      style: {
        display: 'flex',
        flexDirection: 'column',
        gap: '16px',
        padding: '20px',
        color: 'var(--ui-text-primary)',
        backgroundColor: 'var(--ui-surface-background)',
        minHeight: '100%',
      },
      children: [
        jsxs('div', {
          style: {
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
            borderBottom: '1px solid var(--ui-stroke-secondary)',
            paddingBottom: '12px',
          },
          children: [
            jsxs('div', {
              children: [
                jsxs('div', {
                  style: { display: 'flex', alignItems: 'center', gap: '8px' },
                  children: [
                    ShieldLock ? jsx(ShieldLock, { size: 20 }) : null,
                    jsx('h1', {
                      style: { margin: 0, fontSize: '20px', fontWeight: 700 },
                      children: 'Denetim Merkezi',
                    }),
                    createBadge(`Profil: ${meta.profile_name || activeProfile}`, 'neutral'),
                    createBadge('Salt-Okunur (mode=ro)', 'success'),
                  ],
                }),
                jsx('div', {
                  style: { fontSize: '12px', color: 'var(--ui-text-secondary)', marginTop: '4px' },
                  children:
                    'Maliyet mutabakatı, yapılandırılmış işlem geçmişi, güvenlik/onay kanıtları ve doğrulanmış dışa aktarma merkezi',
                }),
              ],
            }),
            jsxs('button', {
              type: 'button',
              onClick: () => snapshotQuery.refetch?.(),
              style: {
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '6px 12px',
                borderRadius: '6px',
                border: '1px solid var(--ui-stroke-secondary)',
                backgroundColor: 'var(--ui-bg-card)',
                color: 'var(--ui-text-primary)',
                cursor: 'pointer',
                fontSize: '12px',
              },
              children: [
                RefreshCw ? jsx(RefreshCw, { size: 14 }) : null,
                snapshotQuery.isFetching ? 'Yenileniyor...' : 'Yenile',
              ],
            }),
          ],
        }),

        // Filter bar
        jsxs('div', {
          style: {
            ...cardStyle,
            display: 'flex',
            flexWrap: 'wrap',
            gap: '10px',
            alignItems: 'center',
          },
          children: [
            jsxs('span', {
              style: { fontSize: '12px', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '4px' },
              children: [SlidersHorizontal ? jsx(SlidersHorizontal, { size: 13 }) : null, 'Filtreler:'],
            }),
            jsxs('select', {
              value: String(days),
              onChange: (e) => setDays(Number(e.target?.value || 0)),
              style: selectStyle,
              children: [
                jsx('option', { value: '7', children: 'Son 7 Gün' }),
                jsx('option', { value: '30', children: 'Son 30 Gün' }),
                jsx('option', { value: '90', children: 'Son 90 Gün' }),
                jsx('option', { value: '0', children: 'Tüm Zamanlar' }),
              ],
            }),
            jsxs('select', {
              value: sourceFilter,
              onChange: (e) => setSourceFilter(e.target?.value || ''),
              style: selectStyle,
              children: [
                jsx('option', { value: '', children: 'Tüm Kaynaklar' }),
                ...(filterOptions.sources || []).map((s) =>
                  jsx('option', { value: s, children: s }, `src-${s}`)
                ),
              ],
            }),
            jsxs('select', {
              value: modelFilter,
              onChange: (e) => setModelFilter(e.target?.value || ''),
              style: selectStyle,
              children: [
                jsx('option', { value: '', children: 'Tüm Modeller' }),
                ...(filterOptions.models || []).map((m) =>
                  jsx('option', { value: m, children: m }, `mod-${m}`)
                ),
              ],
            }),
            jsxs('select', {
              value: toolFilter,
              onChange: (e) => setToolFilter(e.target?.value || ''),
              style: selectStyle,
              children: [
                jsx('option', { value: '', children: 'Tüm Araçlar' }),
                ...(filterOptions.tools || []).map((t) =>
                  jsx('option', { value: t, children: t }, `tool-${t}`)
                ),
              ],
            }),
            jsxs('select', {
              value: costStatusFilter,
              onChange: (e) => setCostStatusFilter(e.target?.value || ''),
              style: selectStyle,
              children: [
                jsx('option', { value: '', children: 'Tüm Maliyet Durumları' }),
                jsx('option', { value: 'actual', children: 'Gerçek (Actual)' }),
                jsx('option', { value: 'estimated', children: 'Tahmini (Estimated)' }),
                jsx('option', { value: 'included', children: 'Abonelik Dahil (Included)' }),
                jsx('option', { value: 'unknown', children: 'Bilinmeyen (Unknown)' }),
              ],
            }),
            jsxs('select', {
              value: outcomeFilter,
              onChange: (e) => setOutcomeFilter(e.target?.value || ''),
              style: selectStyle,
              children: [
                jsx('option', { value: '', children: 'Tüm İşlem Sonuçları' }),
                jsx('option', { value: 'result_returned', children: 'Yanıt Döndü' }),
                jsx('option', { value: 'error_reported', children: 'Yapılandırılmış Hata' }),
                jsx('option', { value: 'blocked', children: 'Engellendi / Geri Çekildi' }),
                jsx('option', { value: 'no_result_recorded', children: 'Yanıt Kaydı Yok' }),
              ],
            }),
          ],
        }),

        // Section Navigation Tabs
        jsxs('div', {
          style: { display: 'flex', gap: '8px', borderBottom: '1px solid var(--ui-stroke-secondary)', paddingBottom: '8px' },
          children: [
            { id: 'costs', label: 'Maliyetler', icon: Activity },
            { id: 'operations', label: 'İşlem Geçmişi', icon: FileText },
            { id: 'approvals', label: 'Yetkiler ve Onaylar', icon: Lock },
            { id: 'reports', label: 'Raporlar', icon: Download },
          ].map((tab) => {
            const isSelected = activeTab === tab.id;
            const IconComp = tab.icon;
            return jsxs(
              'button',
              {
                type: 'button',
                onClick: () => setActiveTab(tab.id),
                style: {
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '8px 14px',
                  borderRadius: '8px',
                  border: '1px solid var(--ui-stroke-secondary)',
                  backgroundColor: isSelected ? 'var(--ui-bg-primary)' : 'var(--ui-bg-card)',
                  color: isSelected ? 'var(--ui-accent)' : 'var(--ui-text-primary)',
                  fontWeight: isSelected ? 700 : 500,
                  cursor: 'pointer',
                  fontSize: '13px',
                },
                children: [
                  IconComp ? jsx(IconComp, { size: 15 }) : null,
                  tab.label,
                ],
              },
              tab.id
            );
          }),
        }),

        // Loading / Error / Empty DB states
        snapshotQuery.isLoading
          ? jsx('div', {
              style: cardStyle,
              children: 'Denetim verileri salt-okunur modda yükleniyor...',
            })
          : snapshotQuery.isError
          ? jsxs('div', {
              style: { ...cardStyle, color: 'var(--ui-red)' },
              children: [
                'Denetim Merkezi arka uç API hatası: ',
                snapshotQuery.error?.message || 'Veri alınamadı.',
              ],
            })
          : meta.db_exists === false
          ? jsx('div', {
              style: cardStyle,
              children:
                'Aktif profilde henüz state.db veritabanı bulunmuyor. Oturumlar çalıştığında maliyet ve işlem kayıtları burada görüntülenecektir.',
            })
          : null,

        // Active Tab Body
        !snapshotQuery.isLoading && !snapshotQuery.isError
          ? activeTab === 'costs'
            ? renderCostsTab()
            : activeTab === 'operations'
            ? renderOperationsTab()
            : activeTab === 'approvals'
            ? renderApprovalsTab()
            : renderReportsTab()
          : null,
      ],
    });
  };
}

export default {
  id: 'audit-center',
  name: 'Denetim Merkezi',
  description:
    'Salt-okunur maliyet/token mutabakatı, işlem geçmişi, yetki/onay kanıtları ve güvenli denetim raporu merkezi.',
  defaultEnabled: false,
  register(ctx) {
    const AuditCenterPage = createAuditCenterComponent(ctx);

    const routeContribution = {
      area: ROUTES_AREA,
      id: 'audit-center.route',
      render: AuditCenterPage,
      data: {
        path: '/audit-center',
        title: 'Denetim Merkezi',
        icon: ShieldLock,
      },
    };

    const navContribution = {
      area: SIDEBAR_NAV_AREA,
      id: 'audit-center.nav',
      order: 95,
      data: {
        label: 'Denetim Merkezi',
        path: '/audit-center',
        icon: ShieldLock,
        section: 'tools',
      },
    };

    const paletteContribution = {
      area: PALETTE_AREA,
      id: 'audit-center.palette.open',
      order: 95,
      data: {
        label: 'Denetim Merkezi: Aç (Maliyetler, İşlem Geçmişi, Yetkiler ve Raporlar)',
        icon: ShieldLock,
        keywords: ['audit', 'denetim', 'maliyet', 'onay', 'rapor', 'güvenlik'],
        href: '/audit-center',
        onSelect: () => {
          host?.ui?.navigate?.('/audit-center');
        },
      },
    };

    if (typeof ctx?.registerMany === 'function') {
      ctx.registerMany([routeContribution, navContribution, paletteContribution]);
    } else if (typeof ctx?.register === 'function') {
      ctx.register(routeContribution);
      ctx.register(navContribution);
      ctx.register(paletteContribution);
    } else if (typeof ctx?.contributions?.register === 'function') {
      ctx.contributions.register(ROUTES_AREA, {
        id: 'audit-center.route',
        path: '/audit-center',
        component: AuditCenterPage,
      });
      ctx.contributions.register(SIDEBAR_NAV_AREA, {
        id: 'audit-center.nav',
        label: 'Denetim Merkezi',
        path: '/audit-center',
        icon: ShieldLock,
        order: 95,
      });
      ctx.contributions.register(PALETTE_AREA, {
        id: 'audit-center.palette.open',
        title: 'Denetim Merkezi: Aç (Maliyetler, İşlem Geçmişi, Yetkiler ve Raporlar)',
        keywords: ['audit', 'denetim', 'maliyet', 'onay', 'rapor', 'güvenlik'],
        action: () => {
          host?.ui?.navigate?.('/audit-center');
        },
      });
    }
  },
};
