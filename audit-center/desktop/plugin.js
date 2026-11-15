// audit-center — desktop half: the read-only Audit Center page (/audit-center), a sidebar
// entry and a palette command. Plain ESM, no build step. The only import surface is
// @hermes/plugin-sdk + react. The UI is bilingual (Turkish / English): see MESSAGES,
// resolveLang() and the language selector in the page header.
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
// Namespace import for optional SDK members (`useI18n`): a named import of an export that an
// older host does not have would fail when the module is linked.
import * as sdk from '@hermes/plugin-sdk';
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

// ── Language ────────────────────────────────────────────────────────────────────────────────

/** Allowed values of the stored `language` preference. */
export const LANGUAGE_PREFS = ['auto', 'tr', 'en'];
/** `ctx.storage` key of the preference (contract: docs/i18n-design.md). */
export const LANGUAGE_STORAGE_KEY = 'language';
/** localStorage key used only when the host gives the plugin no `ctx.storage`. */
export const LANGUAGE_LOCAL_STORAGE_KEY = 'hermes.audit-center.language';
/** Language names are shown in their own language (endonyms), whatever the UI language is. */
export const LANGUAGE_NAMES = { tr: 'Türkçe', en: 'English' };
const NUMBER_LOCALES = { tr: 'tr-TR', en: 'en-US' };
/** Probe key registered through `ctx.i18n` so registration-time labels can read the app locale. */
const APP_LOCALE_PROBE_KEY = 'appLocaleProbe';

export const MESSAGES = {
  tr: {
    'app.title': 'Denetim Merkezi',
    'app.subtitle':
      'Maliyet mutabakatı, yapılandırılmış işlem geçmişi, güvenlik/onay kanıtları ve doğrulanmış dışa aktarma merkezi',
    'palette.open': 'Denetim Merkezi: Aç (Maliyetler, İşlem Geçmişi, Yetkiler ve Raporlar)',
    'header.profile': 'Profil: {name}',
    'header.readOnly': 'Salt-Okunur (mode=ro)',
    'header.refresh': 'Yenile',
    'header.refreshing': 'Yenileniyor...',
    'lang.label': 'Dil',
    'lang.title': 'Arayüz dili (Otomatik, bilgisayarın sistem dilini izler)',
    'lang.auto': 'Otomatik',
    'lang.autoTitle': 'Bilgisayarın sistem dilini izler',

    'filters.label': 'Filtreler:',
    'filters.days7': 'Son 7 Gün',
    'filters.days30': 'Son 30 Gün',
    'filters.days90': 'Son 90 Gün',
    'filters.allTime': 'Tüm Zamanlar',
    'filters.allSources': 'Tüm Kaynaklar',
    'filters.allModels': 'Tüm Modeller',
    'filters.allTools': 'Tüm Araçlar',
    'filters.allCostStatuses': 'Tüm Maliyet Durumları',
    'filters.cost.actual': 'Gerçek (Actual)',
    'filters.cost.estimated': 'Tahmini (Estimated)',
    'filters.cost.included': 'Abonelik Dahil (Included)',
    'filters.cost.unknown': 'Bilinmeyen (Unknown)',
    'filters.allOutcomes': 'Tüm İşlem Sonuçları',
    'filters.outcome.blocked': 'Engellendi / Geri Çekildi',

    'tab.costs': 'Maliyetler',
    'tab.operations': 'İşlem Geçmişi',
    'tab.approvals': 'Yetkiler ve Onaylar',
    'tab.reports': 'Raporlar',

    'state.loading': 'Denetim verileri salt-okunur modda yükleniyor...',
    'state.apiError': 'Denetim Merkezi arka uç API hatası: ',
    'state.noData': 'Veri alınamadı.',
    'state.noDb':
      'Aktif profilde henüz state.db veritabanı bulunmuyor. Oturumlar çalıştığında maliyet ve işlem kayıtları burada görüntülenecektir.',

    'costStatus.actual': 'Gerçek (Sağlayıcı)',
    'costStatus.estimated': 'Tahmini (Fiyat Tablosu)',
    'costStatus.included': 'Abonelik Dahil (Ayrı Ücret Doğrulanmadı)',
    'costStatus.unknown': 'Bilinmeyen ($0 Değildir)',
    'outcome.result_returned': 'Yanıt Döndü',
    'outcome.error_reported': 'Yapılandırılmış Hata',
    'outcome.blocked': 'Engellendi / Durduruldu',
    'outcome.no_result_recorded': 'Yanıt Kaydı Yok',
    'approvalKind.smart_auto': 'Akıllı Onay (Otomatik)',
    'approvalKind.user_explicit': 'Kullanıcı Onayı (Açık)',
    'approvalKind.withdrawn': 'Onay Geri Çekildi (Engellendi)',
    'approvalKind.denied_or_blocked': 'Reddedildi / Engellendi',
    'approvalKind.none_recorded': 'Kayıtlı Onay Yok',

    'usd.included': 'Abonelik Dahil (Ayrı ücret doğrulanmadı)',
    'usd.unknown': 'Bilinmiyor ($0 değil)',
    'usd.invalid': 'Bilinmiyor',

    'costs.noticeTitle': 'Zaman Seçimi ve Maliyet Doğruluk Bildirimi',
    'costs.timeNotice':
      'Zaman aralığı filtresi oturumları başlangıç zamanına (started_at) göre seçer ve seçilen oturumların yaşam boyu kullanım toplamlarını gösterir; dönem içi kısmi token harcaması ayrı bir zaman serisi tablosunda tutulmadığından oturum bazında mutabakat yapılır.',
    'costs.notePrefix': 'Not: ',
    'costs.noteReasoning': 'Akıl Yürütme (Reasoning) tokenları',
    'costs.noteMiddle': ' ayrı raporlanır; Çıktı (Output) veya Toplam (Total) token sayılarına ',
    'costs.noteNotAdded': 'eklenmez',
    'costs.noteRest':
      '. Bilinmeyen (Unknown) maliyet sıfır ($0) değildir; Abonelik Dahil (Included) kullanım ise ayrı fatura/ücret doğrulaması anlamına gelmez. ',
    'costs.reconciliation':
      'Çift sayım önleme mutabakatı: {dedup} oturum tekilleştirildi, {residual} oturumda fark (residual) eklendi, {direct} oturum doğrudan oturum tablosundan okundu.',
    'costs.actualTitle': 'Gerçek Maliyet (Sağlayıcı)',
    'costs.actualCount': '{n} gerçek maliyet kaydı',
    'costs.actualCount.one': '{n} gerçek maliyet kaydı',
    'costs.estimatedTitle': 'Tahmini Maliyet (Statik Tablo)',
    'costs.estimatedCount': '{n} tahmini maliyet kaydı',
    'costs.estimatedCount.one': '{n} tahmini maliyet kaydı',
    'costs.conflicts': ' ({n} abonelik/maliyet çakışması korundu)',
    'costs.unknownTitle': 'Bilinmeyen Maliyet Kayıtları',
    'costs.records': '{n} Kayıt',
    'costs.records.one': '{n} Kayıt',
    'costs.unknownTokens': '{n} token (Fiyatlandırılamadı, $0 değildir)',
    'costs.includedTitle': 'Abonelik Dahil Kullanım',
    'costs.includedTokens': '{n} token (Ayrı ücret doğrulanmadı)',
    'tokens.input': 'Girdi (Input) Token',
    'tokens.output': 'Çıktı (Output) Token',
    'tokens.cacheRead': 'Önbellek Okuma (Cache Read)',
    'tokens.cacheWrite': 'Önbellek Yazma (Cache Write)',
    'tokens.total': 'Toplam Token (Reasoning Hariç)',
    'tokens.reasoning': 'Akıl Yürütme (Reasoning - Ayrı)',
    'costs.byModelTitle': 'Modele Göre Maliyet ve Token Dağılımı',
    'costs.byModelEmpty': 'Seçili filtreler için model kullanım kaydı bulunamadı.',
    'costs.byProviderTitle': 'Sağlayıcıya Göre Dağılım',
    'costs.byTaskTitle': 'Göreve (Task) Göre Dağılım',
    'costs.noRecords': 'Kayıt yok.',
    'costs.bySessionTitle': 'Oturum Bazlı Maliyet ve Token Özeti',
    'costs.bySessionEmpty': 'Oturum kaydı bulunamadı.',

    'col.model': 'Model',
    'col.provider': 'Sağlayıcı',
    'col.apiCalls': 'API Çağrısı',
    'col.input': 'Girdi',
    'col.output': 'Çıktı',
    'col.cacheReadWrite': 'Önbellek (O/Y)',
    'col.totalTokens': 'Toplam Token',
    'col.reasoningSeparate': 'Reasoning (Ayrı)',
    'col.costStatus': 'Maliyet Durumu',
    'col.actualEstimatedUsd': 'Gerçek / Tahmini USD',
    'col.billingMode': 'Ücretlendirme Modu',
    'col.reasoning': 'Reasoning',
    'col.unknownRecords': 'Bilinmeyen Kayıt',
    'col.task': 'Görev (Task)',
    'col.sessionId': 'Oturum ID',
    'col.source': 'Kaynak',
    'col.started': 'Başlangıç',
    'col.inputOutput': 'Girdi / Çıktı',
    'col.costUsd': 'Maliyet (USD)',
    'col.recordOrigin': 'Veri Kaynağı',
    'col.time': 'Zaman',
    'col.toolWithHint': 'Araç (Tool)',
    'col.disposition': 'Etki Durumu (Disposition)',
    'col.structuredOutcome': 'Yapılandırılmış Sonuç',
    'col.exitCode': 'Çıkış Kodu',
    'col.approvalEvidence': 'Onay Kanıtı',
    'col.tool': 'Araç',
    'col.approvalKind': 'Onay Türü',
    'col.decision': 'Karar',
    'col.actorEvidence': 'Aktör Kanıtı',
    'col.operationOutcome': 'İşlem Sonucu',
    'col.policySetting': 'Politika Ayarı',
    'col.valueStatus': 'Değer / Durum',

    'ops.noticeTitle': 'İşlem Kanıtı ve Gizlilik Sınırı',
    'ops.sideEffectNotice':
      'Araç yanıtı kaydedildi; harici yan etkinin gerçekleştiği yalnızca yanıt varlığıyla kanıtlanamaz.',
    'ops.privacyNotice':
      'Gizlilik koruması öncelikle ham mesaj metinleri, araç argümanları ve komut çıktılarının tamamen hariç tutulması (izinli alan listesi) ile sağlanır; kısa üstveri alanlarında ise agent.redact ve desen temizliği ek savunma katmanı olarak uygulanır.',
    'ops.title': 'Araç İşlem Geçmişi (Toplam: {n})',
    'ops.empty': 'Seçili filtreler için araç işlemi bulunamadı.',

    'approvals.modeTitle': 'Onay Modu (Aktif Politika)',
    'approvals.unavailableValue': 'MEVCUT DEĞİL',
    'approvals.unavailableShort': 'Mevcut değil (Yapılandırma okunamadı)',
    'approvals.smartEnabled': 'Akıllı onay (smart) etkin',
    'approvals.manualMode': 'Manuel / standart mod',
    'approvals.smartTitle': 'Akıllı Otomatik Onaylar',
    'approvals.smartSub': 'Yapılandırılmış terminal kanıtı',
    'approvals.userTitle': 'Açık Kullanıcı Onayları',
    'approvals.userSub': 'Kullanıcı tarafından onaylanan',
    'approvals.blockedTitle': 'Geri Çekilen / Engellenen',
    'approvals.blockedSub': 'Çalıştırma öncesi durdurulan',
    'approvals.policyTitle': 'Salt-Okunur Güvenlik ve Yetki Politikası Özeti (İzinli Alanlar)',
    'approvals.policyUnavailable':
      'Mevcut değil (Yapılandırma okunamadı — varsayılan güvenlik değerleri varsayılmaz).',
    'policy.approvalMode': 'Onay Modu (approvals.mode)',
    'policy.elevated': 'Yönetici Komut Politikası / Çalıştırma İzni Politikası',
    'policy.tirith': 'Tirith Güvenlik Denetimi (tirith_enabled / fail_open)',
    'policy.tirithValue': '{state} (Fail-open: {failOpen})',
    'policy.blocklist': 'Web Sitesi Engelleme Listesi (Alan Adı / Paylaşılan Dosya Sayısı)',
    'policy.blocklistValue': '{state} ({domains} alan adı, {files} dosya)',
    'policy.pii': 'PII Maskeleme (security.redact_pii)',
    'policy.terminal': 'Terminal Arka Ucu ve Konteyner Ağı',
    'policy.terminalValue': '{backend} (Ağ: {network})',
    'policy.plugins': 'Etkin Eklenti / Devre Dışı Eklenti / MCP Sunucu Sayısı',
    'policy.pluginsValue': '{enabled} etkin / {disabled} devre dışı / {mcp} MCP',
    'common.enabled': 'Etkin',
    'common.disabled': 'Devre Dışı',
    'common.yes': 'Evet',
    'common.no': 'Hayır',
    'common.on': 'Açık',
    'common.off': 'Kapalı',
    'approvals.gapsTitle':
      'Kanıt Boşlukları ve Mimari Sınırlamalar (Üretilmeyen / Mevcut Olmayan Kayıtlar)',
    'gap.unavailable': 'Mevcut değil',
    'gap.available': 'Mevcut',
    'gap.actor_identity':
      'Hermes yerel veritabanı onay veren kullanıcının kimliğini (kullanıcı adı, IP veya oturum açma kimliği) kaydetmez; yalnızca kullanıcı onayı veya akıllı onay (smart approval) ayrımı mevcuttur.',
    'gap.standalone_approval_log':
      'Bağımsız bir onay geçmişi tablosu bulunmamaktadır; geçmiş onay kayıtları yalnızca araç (terminal) JSON yanıtlarının üst düzey yapılandırılmış alanlarından çıkarılır.',
    'gap.config_change_history':
      'Geçmiş config.yaml değişiklik günlüğü tutulmamaktadır; yalnızca aktif profilin mevcut salt-okunur politika özeti gösterilir.',
    'gap.rbac_model':
      'Hermes tek kullanıcılı yerel/ağ geçidi profil modeliyle çalışır; çok kullanıcılı RBAC (rol tabanlı erişim kontrolü) matrisi bulunmaz.',
    'approvals.eventsTitle': 'Geçmiş Yapılandırılmış Onay ve Engelleme Kayıtları',
    'approvals.eventsEmpty':
      'Seçili zaman aralığında yapılandırılmış onay veya engelleme kaydı bulunamadı.',

    'reports.title': 'Denetim Raporu Dışa Aktarma (JSON ve CSV)',
    'reports.description':
      'Dışa aktarılan raporlar yalnızca izin verilen (allowlisted) üstveri sütunlarını içerir; ham istemler (prompts), mesaj içerikleri ve araç argümanları/çıktıları tamamen hariç tutulur. Kısa üstveri dizgilerinde agent.redact(force=True, redact_url_credentials=True) ve desen temizliği ek savunma katmanı olarak çalışır. CSV hücreleri formül enjeksiyonuna (=, +, -, @, sekme, satır başı) karşı otomatik olarak etkisizleştirilir.',
    'reports.scope': 'Kapsam:',
    'reports.scopeAll': 'Tümü (Maliyetler + İşlemler + Onaylar)',
    'reports.scopeCosts': 'Yalnızca Maliyetler',
    'reports.scopeOperations': 'Yalnızca İşlem Geçmişi',
    'reports.scopeApprovals': 'Yalnızca Yetkiler ve Onaylar',
    'reports.chooseFolder': 'Klasör Seç',
    'reports.exportJson': 'JSON Olarak Dışa Aktar',
    'reports.exportCsv': 'CSV Olarak Dışa Aktar',
    'reports.pdfTitle': 'PDF Dışa Aktarma Durumu (v1 Kapsam Notu)',
    'reports.pdfBody':
      'PDF rapor üretimi Denetim Merkezi v1 sürümünde mevcut değildir (ertelenmiştir). Denetim bütünlüğü ve geri okuma doğrulaması için yalnızca yapılandırılmış JSON ve formül korumalı CSV dışa aktarımları sunulmaktadır.',

    'export.selectedFolder': 'Seçilen Klasör',
    'export.folder': 'Klasör',
    'export.folderChosen': 'Dışa aktarma klasörü seçildi: {name}',
    'export.folderFailed': 'Klasör seçimi başarısız: {error}',
    'export.noFileAccess': 'Masaüstü dosya erişimi (ctx.files) bu ortamda kullanılamıyor.',
    'export.preparing': '{format} raporu hazırlanıyor ve doğrulanıyor...',
    'export.cancelled': 'Klasör seçimi iptal edildi; dosya kaydedilmedi.',
    'export.writeFailed': 'Dosya yazılamadı.',
    'export.readBackFailed': 'Geri okuma doğrulaması başarısız oldu (içerik uyuşmazlığı).',
    'export.success': 'Dosya başarıyla yazıldı ve geri okunarak doğrulandı: {file} ({bytes} bayt).',
    'export.failed': 'Dışa aktarma hatası: {error}',
  },
  en: {
    'app.title': 'Audit Center',
    'app.subtitle':
      'Cost reconciliation, structured operation history, security/approval evidence and verified exports',
    'palette.open': 'Audit Center: Open (Costs, Operations, Permissions and Reports)',
    'header.profile': 'Profile: {name}',
    'header.readOnly': 'Read-only (mode=ro)',
    'header.refresh': 'Refresh',
    'header.refreshing': 'Refreshing...',
    'lang.label': 'Language',
    'lang.title': "Interface language (Auto follows the computer's system language)",
    'lang.auto': 'Auto',
    'lang.autoTitle': "Follows the computer's system language",

    'filters.label': 'Filters:',
    'filters.days7': 'Last 7 days',
    'filters.days30': 'Last 30 days',
    'filters.days90': 'Last 90 days',
    'filters.allTime': 'All time',
    'filters.allSources': 'All sources',
    'filters.allModels': 'All models',
    'filters.allTools': 'All tools',
    'filters.allCostStatuses': 'All cost statuses',
    'filters.cost.actual': 'Actual',
    'filters.cost.estimated': 'Estimated',
    'filters.cost.included': 'Subscription included',
    'filters.cost.unknown': 'Unknown',
    'filters.allOutcomes': 'All outcomes',
    'filters.outcome.blocked': 'Blocked / withdrawn',

    'tab.costs': 'Costs',
    'tab.operations': 'Operations',
    'tab.approvals': 'Permissions & approvals',
    'tab.reports': 'Reports',

    'state.loading': 'Loading audit data in read-only mode...',
    'state.apiError': 'Audit Center backend API error: ',
    'state.noData': 'No data received.',
    'state.noDb':
      'The active profile has no state.db yet. Cost and operation records will appear here once sessions run.',

    'costStatus.actual': 'Actual (provider)',
    'costStatus.estimated': 'Estimated (price table)',
    'costStatus.included': 'Subscription included (separate charge not verified)',
    'costStatus.unknown': 'Unknown (not $0)',
    'outcome.result_returned': 'Result returned',
    'outcome.error_reported': 'Structured error',
    'outcome.blocked': 'Blocked / stopped',
    'outcome.no_result_recorded': 'No result recorded',
    'approvalKind.smart_auto': 'Smart approval (automatic)',
    'approvalKind.user_explicit': 'User approval (explicit)',
    'approvalKind.withdrawn': 'Approval withdrawn (blocked)',
    'approvalKind.denied_or_blocked': 'Denied / blocked',
    'approvalKind.none_recorded': 'No approval recorded',

    'usd.included': 'Subscription included (separate charge not verified)',
    'usd.unknown': 'Unknown (not $0)',
    'usd.invalid': 'Unknown',

    'costs.noticeTitle': 'Time selection and cost accuracy notice',
    'costs.timeNotice':
      'The date range filter selects sessions by start time (started_at) and shows the lifetime usage totals of the selected sessions; partial in-period token spend is not stored in a separate time-series table, so reconciliation is done per session.',
    'costs.notePrefix': 'Note: ',
    'costs.noteReasoning': 'Reasoning tokens',
    'costs.noteMiddle': ' are reported separately and are ',
    'costs.noteNotAdded': 'not added',
    'costs.noteRest':
      ' to output or total token counts. Unknown cost is not zero ($0), and subscription-included usage does not mean a separate invoice or charge was verified. ',
    'costs.reconciliation':
      'Double-count reconciliation: {dedup} sessions deduplicated, a residual added for {residual} sessions, {direct} sessions read directly from the sessions table.',
    'costs.actualTitle': 'Actual cost (provider)',
    'costs.actualCount': '{n} actual cost records',
    'costs.actualCount.one': '{n} actual cost record',
    'costs.estimatedTitle': 'Estimated cost (static table)',
    'costs.estimatedCount': '{n} estimated cost records',
    'costs.estimatedCount.one': '{n} estimated cost record',
    'costs.conflicts': ' ({n} subscription/cost conflicts kept)',
    'costs.unknownTitle': 'Unknown cost records',
    'costs.records': '{n} records',
    'costs.records.one': '{n} record',
    'costs.unknownTokens': '{n} tokens (could not be priced, not $0)',
    'costs.includedTitle': 'Subscription-included usage',
    'costs.includedTokens': '{n} tokens (separate charge not verified)',
    'tokens.input': 'Input tokens',
    'tokens.output': 'Output tokens',
    'tokens.cacheRead': 'Cache read',
    'tokens.cacheWrite': 'Cache write',
    'tokens.total': 'Total tokens (excl. reasoning)',
    'tokens.reasoning': 'Reasoning (separate)',
    'costs.byModelTitle': 'Cost and tokens by model',
    'costs.byModelEmpty': 'No model usage records for the selected filters.',
    'costs.byProviderTitle': 'By provider',
    'costs.byTaskTitle': 'By task',
    'costs.noRecords': 'No records.',
    'costs.bySessionTitle': 'Cost and tokens per session',
    'costs.bySessionEmpty': 'No session records found.',

    'col.model': 'Model',
    'col.provider': 'Provider',
    'col.apiCalls': 'API calls',
    'col.input': 'Input',
    'col.output': 'Output',
    'col.cacheReadWrite': 'Cache (R/W)',
    'col.totalTokens': 'Total tokens',
    'col.reasoningSeparate': 'Reasoning (separate)',
    'col.costStatus': 'Cost status',
    'col.actualEstimatedUsd': 'Actual / estimated USD',
    'col.billingMode': 'Billing mode',
    'col.reasoning': 'Reasoning',
    'col.unknownRecords': 'Unknown records',
    'col.task': 'Task',
    'col.sessionId': 'Session ID',
    'col.source': 'Source',
    'col.started': 'Started',
    'col.inputOutput': 'Input / output',
    'col.costUsd': 'Cost (USD)',
    'col.recordOrigin': 'Data origin',
    'col.time': 'Time',
    'col.toolWithHint': 'Tool',
    'col.disposition': 'Effect disposition',
    'col.structuredOutcome': 'Structured outcome',
    'col.exitCode': 'Exit code',
    'col.approvalEvidence': 'Approval evidence',
    'col.tool': 'Tool',
    'col.approvalKind': 'Approval kind',
    'col.decision': 'Decision',
    'col.actorEvidence': 'Actor evidence',
    'col.operationOutcome': 'Outcome',
    'col.policySetting': 'Policy setting',
    'col.valueStatus': 'Value / status',

    'ops.noticeTitle': 'Operation evidence and privacy boundary',
    'ops.sideEffectNotice':
      'A tool response was recorded; the presence of a response alone does not prove that an external side effect happened.',
    'ops.privacyNotice':
      'Privacy is protected first by leaving out raw message text, tool arguments and command output entirely (field allow-list); on short metadata fields agent.redact and pattern scrubbing add a second layer of defence.',
    'ops.title': 'Tool operation history (total: {n})',
    'ops.empty': 'No tool operations for the selected filters.',

    'approvals.modeTitle': 'Approval mode (active policy)',
    'approvals.unavailableValue': 'UNAVAILABLE',
    'approvals.unavailableShort': 'Unavailable (config could not be read)',
    'approvals.smartEnabled': 'Smart approval enabled',
    'approvals.manualMode': 'Manual / standard mode',
    'approvals.smartTitle': 'Smart auto-approvals',
    'approvals.smartSub': 'Structured terminal evidence',
    'approvals.userTitle': 'Explicit user approvals',
    'approvals.userSub': 'Approved by the user',
    'approvals.blockedTitle': 'Withdrawn / blocked',
    'approvals.blockedSub': 'Stopped before execution',
    'approvals.policyTitle': 'Read-only security and permission policy summary (allow-listed fields)',
    'approvals.policyUnavailable':
      'Unavailable (config could not be read — no secure defaults are assumed).',
    'policy.approvalMode': 'Approval mode (approvals.mode)',
    'policy.elevated': 'Admin command policy / execute-permission policy',
    'policy.tirith': 'Tirith security scan (tirith_enabled / fail_open)',
    'policy.tirithValue': '{state} (fail-open: {failOpen})',
    'policy.blocklist': 'Website blocklist (domains / shared files)',
    'policy.blocklistValue': '{state} ({domains} domains, {files} files)',
    'policy.pii': 'PII redaction (security.redact_pii)',
    'policy.terminal': 'Terminal backend and container network',
    'policy.terminalValue': '{backend} (network: {network})',
    'policy.plugins': 'Enabled plugins / disabled plugins / MCP servers',
    'policy.pluginsValue': '{enabled} enabled / {disabled} disabled / {mcp} MCP',
    'common.enabled': 'Enabled',
    'common.disabled': 'Disabled',
    'common.yes': 'Yes',
    'common.no': 'No',
    'common.on': 'On',
    'common.off': 'Off',
    'approvals.gapsTitle': 'Evidence gaps and architectural limits (records not produced / not available)',
    'gap.unavailable': 'Unavailable',
    'gap.available': 'Available',
    'gap.actor_identity':
      'The local Hermes database does not record the identity of the approving user (user name, IP or login identity); only the distinction between user approval and smart approval is available.',
    'gap.standalone_approval_log':
      'There is no standalone approval history table; past approval records are derived only from top-level structured fields of tool (terminal) JSON responses.',
    'gap.config_change_history':
      'No history of config.yaml changes is kept; only the current read-only policy summary of the active profile is shown.',
    'gap.rbac_model':
      'Hermes runs on a single-user local/gateway profile model; there is no multi-user RBAC (role-based access control) matrix.',
    'approvals.eventsTitle': 'Past structured approval and block records',
    'approvals.eventsEmpty': 'No structured approval or block records in the selected period.',

    'reports.title': 'Audit report export (JSON and CSV)',
    'reports.description':
      'Exported reports contain only allow-listed metadata columns; raw prompts, message content and tool arguments/outputs are left out entirely. On short metadata strings agent.redact(force=True, redact_url_credentials=True) and pattern scrubbing add a second layer of defence. CSV cells are neutralized against formula injection (=, +, -, @, tab, carriage return).',
    'reports.scope': 'Scope:',
    'reports.scopeAll': 'All (costs + operations + approvals)',
    'reports.scopeCosts': 'Costs only',
    'reports.scopeOperations': 'Operations only',
    'reports.scopeApprovals': 'Permissions & approvals only',
    'reports.chooseFolder': 'Choose folder',
    'reports.exportJson': 'Export as JSON',
    'reports.exportCsv': 'Export as CSV',
    'reports.pdfTitle': 'PDF export status (v1 scope note)',
    'reports.pdfBody':
      'PDF reports are not available in Audit Center v1 (deferred). For audit integrity and read-back verification only structured JSON and formula-safe CSV exports are offered.',

    'export.selectedFolder': 'Selected folder',
    'export.folder': 'Folder',
    'export.folderChosen': 'Export folder selected: {name}',
    'export.folderFailed': 'Folder selection failed: {error}',
    'export.noFileAccess': 'Desktop file access (ctx.files) is not available here.',
    'export.preparing': 'Preparing and verifying the {format} report...',
    'export.cancelled': 'Folder selection cancelled; nothing was saved.',
    'export.writeFailed': 'The file could not be written.',
    'export.readBackFailed': 'Read-back verification failed (content mismatch).',
    'export.success': 'File written and verified by reading it back: {file} ({bytes} bytes).',
    'export.failed': 'Export failed: {error}',
  },
};

/** A backend-reported system language → 'tr' | 'en', or null when absent/unusable (older backend). */
export function normalizeSystemLang(value) {
  const text = String(value || '').trim().toLowerCase();
  if (text.startsWith('tr')) return 'tr';
  if (text.startsWith('en')) return 'en';
  return null;
}

/**
 * Effective UI language. `pref` 'tr' | 'en' wins; Auto follows the computer's system language
 * reported by the backend (`meta.system_lang` / `GET /locale`); without it (older backend) the app
 * locale decides (callers pass `useI18n().locale`, else navigator.language): tr* → 'tr', else 'en'.
 */
export function resolveLang(pref, systemLang, appLocale) {
  if (pref === 'tr' || pref === 'en') return pref;
  const system = normalizeSystemLang(systemLang);
  if (system) return system;
  return String(appLocale || '').toLowerCase().startsWith('tr') ? 'tr' : 'en';
}

/**
 * Per-registration memory of the backend's system language, shared by the page and the
 * registration-time labels. `legacyBackend` is set once a snapshot arrives without `system_lang`.
 */
export function createSystemLangStore() {
  const listeners = new Set();
  const store = {
    value: null,
    legacyBackend: false,
    get: () => store.value,
    set(next) {
      const lang = normalizeSystemLang(next);
      if (!lang) return;
      store.legacyBackend = false;
      if (lang === store.value) return;
      store.value = lang;
      for (const listener of Array.from(listeners)) {
        try {
          listener(lang);
        } catch (_e) {
          // A failing listener must not break the others.
        }
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return store;
}

export function normalizeLangPref(value) {
  return LANGUAGE_PREFS.includes(value) ? value : 'auto';
}

/** Translate `key` into `lang` with `{name}` interpolation; missing key → English → the key. */
// Plural: when vars.count === 1 and the catalog has `<key>.one`, that singular form is used.
export function t(lang, key, vars) {
  if (vars && vars.count === 1) {
    const one = MESSAGES[lang]?.[`${key}.one`] ?? MESSAGES.en[`${key}.one`];
    if (one != null) key = `${key}.one`;
  }
  let text = MESSAGES[lang]?.[key];
  if (text == null) text = MESSAGES.en[key];
  if (text == null) return key;
  if (vars) {
    text = text.replace(/\{(\w+)\}/g, (whole, name) => (name in vars ? String(vars[name]) : whole));
  }
  return text;
}

function navigatorLanguage() {
  try {
    return (typeof navigator !== 'undefined' && navigator && navigator.language) || '';
  } catch (_e) {
    return '';
  }
}

/** Stored preference: `ctx.storage` when the host provides it, otherwise localStorage. */
export function readLanguagePref(ctx) {
  try {
    if (ctx?.storage && typeof ctx.storage.get === 'function') {
      return normalizeLangPref(ctx.storage.get(LANGUAGE_STORAGE_KEY, 'auto'));
    }
  } catch (_e) {
    // Fall through to localStorage.
  }
  try {
    if (typeof localStorage !== 'undefined' && localStorage) {
      return normalizeLangPref(localStorage.getItem(LANGUAGE_LOCAL_STORAGE_KEY) || 'auto');
    }
  } catch (_e) {
    // Storage blocked (private mode, sandbox): behave as Auto.
  }
  return 'auto';
}

/** Persist the preference; returns where it went ('ctx.storage' | 'localStorage' | null). */
export function writeLanguagePref(ctx, pref) {
  const value = normalizeLangPref(pref);
  try {
    if (ctx?.storage && typeof ctx.storage.set === 'function') {
      Promise.resolve(ctx.storage.set(LANGUAGE_STORAGE_KEY, value)).catch(() => undefined);
      return 'ctx.storage';
    }
  } catch (_e) {
    // Fall through to localStorage.
  }
  try {
    if (typeof localStorage !== 'undefined' && localStorage) {
      localStorage.setItem(LANGUAGE_LOCAL_STORAGE_KEY, value);
      return 'localStorage';
    }
  } catch (_e) {
    // Not persisted; the in-memory choice still applies to this page.
  }
  return null;
}

/** App locale inside React: `useI18n().locale` when the host has it, else navigator.language. */
function useAppLocale() {
  const useI18n = sdk.useI18n;
  let locale = null;
  if (typeof useI18n === 'function') {
    try {
      locale = useI18n()?.locale || null;
    } catch (_e) {
      locale = null;
    }
  }
  return locale || navigatorLanguage() || 'en';
}

/** App locale outside React (registration-time labels), via the probe bundle in `ctx.i18n`. */
function registrationAppLocale(ctx) {
  try {
    const probed = ctx?.i18n?.t?.(APP_LOCALE_PROBE_KEY);
    if (probed === 'tr' || probed === 'en') return probed;
  } catch (_e) {
    // Older host without plugin i18n.
  }
  return navigatorLanguage() || 'en';
}

// ── Formatting (follows the UI language) ──────────────────────────────────────────────────

function numberLocale(lang) {
  return NUMBER_LOCALES[lang] || NUMBER_LOCALES.en;
}

function formatInt(val, lang) {
  if (val == null || Number.isNaN(Number(val))) return '0';
  return Number(val).toLocaleString(numberLocale(lang));
}

function formatUsd(val, status, lang) {
  if (status === 'included') {
    return t(lang, 'usd.included');
  }
  if (status === 'unknown' || val == null) {
    return t(lang, 'usd.unknown');
  }
  const num = Number(val);
  if (Number.isNaN(num)) return t(lang, 'usd.invalid');
  const digits = num > 0 && num < 0.0001 ? 6 : 4;
  return `$${num.toLocaleString(numberLocale(lang), {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

function formatTimestamp(ts, lang) {
  if (!ts) return '-';
  try {
    return new Date(Number(ts) * 1000).toLocaleString(numberLocale(lang));
  } catch (_e) {
    return String(ts);
  }
}

/** Label for a stable enum value; unknown values are shown verbatim. */
function enumLabel(lang, prefix, value) {
  const key = `${prefix}.${value}`;
  const text = t(lang, key);
  return text === key ? value : text;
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

// ── Page ───────────────────────────────────────────────────────────────────────────────────

function createAuditCenterComponent(ctx, onLanguagePrefChange, systemLangStore = createSystemLangStore()) {
  return function AuditCenterPage() {
    const [activeTab, setActiveTab] = useState('costs');
    const [days, setDays] = useState(30);
    const [sourceFilter, setSourceFilter] = useState('');
    const [modelFilter, setModelFilter] = useState('');
    const [toolFilter, setToolFilter] = useState('');
    const [costStatusFilter, setCostStatusFilter] = useState('');
    const [outcomeFilter, setOutcomeFilter] = useState('');
    const [exportSection, setExportSection] = useState('all');
    // Export status is kept as a catalog key + variables so it re-renders in a newly chosen language.
    const [exportState, setExportState] = useState({
      busy: false,
      status: null,
      messageKey: '',
      messageVars: null,
      folderName: '',
      filename: '',
    });
    const [langPref, setLangPref] = useState(() => readLanguagePref(ctx));

    const appLocale = useAppLocale();
    // Language used when the backend does not report a system language (older backend).
    const fallbackLang = resolveLang('auto', null, appLocale);

    const changeLangPref = (value) => {
      const next = normalizeLangPref(value);
      setLangPref(next);
      writeLanguagePref(ctx, next);
      if (typeof onLanguagePrefChange === 'function') onLanguagePrefChange(next);
    };

    const rawProfile = useValue(host?.state?.profile);
    const focusedProfile = useValue(host?.state?.focusedSessionProfile);
    const activeProfile = rawProfile || focusedProfile || 'default';
    const epoch = useGatewayActivationEpoch ? useGatewayActivationEpoch() : gatewayActivationEpoch();

    // `requestLang` null → no `lang` parameter: the backend answers in the system language.
    const buildQueryString = useCallback((requestLang) => {
      const params = new URLSearchParams();
      params.set('days', String(days));
      params.set('limit', '150');
      if (requestLang) params.set('lang', requestLang);
      if (sourceFilter) params.set('source', sourceFilter);
      if (modelFilter) params.set('model', modelFilter);
      if (toolFilter) params.set('tool_name', toolFilter);
      if (costStatusFilter) params.set('cost_status', costStatusFilter);
      if (outcomeFilter) params.set('outcome', outcomeFilter);
      return params.toString();
    }, [days, sourceFilter, modelFilter, toolFilter, costStatusFilter, outcomeFilter]);

    const explicitLang = langPref === 'tr' || langPref === 'en' ? langPref : null;

    const snapshotQuery = useQuery({
      queryKey: [
        'audit-center',
        activeProfile,
        epoch,
        days,
        // Auto is keyed by the preference: the language comes back with the snapshot itself, so
        // learning the system language never triggers a second load. The app-locale fallback is
        // part of the key too: an older backend (or one that cannot detect the system language)
        // is asked in that language, so an app-locale change must refetch instead of serving the
        // snapshot cached in the previous language.
        explicitLang || 'auto',
        explicitLang ? null : fallbackLang,
        sourceFilter,
        modelFilter,
        toolFilter,
        costStatusFilter,
        outcomeFilter,
      ],
      queryFn: async () => {
        if (explicitLang) return await fetchPluginJson(ctx, `/snapshot?${buildQueryString(explicitLang)}`);
        // Auto: an older backend (known to lack system_lang) is asked in the fallback language
        // directly; otherwise send no `lang` and let the backend use the system language.
        const first = await fetchPluginJson(
          ctx,
          `/snapshot?${buildQueryString(systemLangStore.legacyBackend ? fallbackLang : null)}`
        );
        const reported = normalizeSystemLang(first?.meta?.system_lang);
        if (reported) {
          systemLangStore.set(reported);
          return first;
        }
        systemLangStore.legacyBackend = true;
        const servedLang = first?.meta?.lang;
        if (servedLang && servedLang !== fallbackLang) {
          // Older backend: it defaulted to Turkish; ask again so report text matches the UI.
          return await fetchPluginJson(ctx, `/snapshot?${buildQueryString(fallbackLang)}`);
        }
        return first;
      },
      refetchInterval: 30000,
    });

    // UI language: preference → system language (from this snapshot, or GET /locale at registration)
    // → app locale. While the first snapshot loads, the app locale is used without an extra spinner.
    const lang = resolveLang(
      langPref,
      normalizeSystemLang(snapshotQuery.data?.meta?.system_lang) || systemLangStore.get(),
      appLocale
    );
    const tr = (key, vars) => t(lang, key, vars);
    const fmtInt = (val) => formatInt(val, lang);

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
            folderName: folder.name || folder.path || '',
            status: 'info',
            messageKey: 'export.folderChosen',
            messageVars: { name: folder.name || null },
          }));
        }
      } catch (err) {
        setExportState((prev) => ({
          ...prev,
          status: 'error',
          messageKey: 'export.folderFailed',
          messageVars: { error: err?.message || String(err) },
        }));
      }
    };

    const handleExport = async (format) => {
      if (!ctx?.files) {
        setExportState({
          busy: false,
          status: 'error',
          messageKey: 'export.noFileAccess',
          messageVars: null,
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
        messageKey: 'export.preparing',
        messageVars: { format: format.toUpperCase() },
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
            messageKey: 'export.cancelled',
            messageVars: null,
          }));
          return;
        }

        // Send the resolved UI language, so the generated report text matches the UI.
        const params = new URLSearchParams(buildQueryString(lang));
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
          throw new Error(writeRes.error || writeRes.reason || t(lang, 'export.writeFailed'));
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
          throw new Error(t(lang, 'export.readBackFailed'));
        }

        setExportState({
          busy: false,
          status: 'success',
          folderName: folder.name || '',
          filename: baseFilename,
          messageKey: 'export.success',
          messageVars: { file: baseFilename, bytesRaw: content.length },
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
          messageKey: 'export.failed',
          messageVars: { error: err?.message || String(err) },
        }));
      }
    };

    const exportMessage = () => {
      if (!exportState.messageKey) return '';
      const vars = { ...(exportState.messageVars || {}) };
      if (exportState.messageKey === 'export.folderChosen' && !vars.name) vars.name = tr('export.folder');
      if (vars.bytesRaw != null) vars.bytes = fmtInt(vars.bytesRaw);
      return tr(exportState.messageKey, vars);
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

    const selectStyle = {
      padding: '5px 8px',
      borderRadius: '6px',
      border: '1px solid var(--ui-stroke-secondary)',
      backgroundColor: 'var(--ui-bg-secondary)',
      color: 'var(--ui-text-primary)',
      fontSize: '12px',
    };

    const headerRow = (keys) =>
      jsx('thead', {
        children: jsxs('tr', {
          children: keys.map((key) => jsx('th', { style: thStyle, children: tr(key) }, key)),
        }),
      });

    const sectionTitle = (key, margin = '0 0 10px 0') =>
      jsx('h3', {
        style: { margin, fontSize: '14px', fontWeight: 600 },
        children: tr(key),
      });

    const emptyLine = (key) =>
      jsx('div', { style: { color: 'var(--ui-text-secondary)', fontSize: '12px' }, children: tr(key) });

    const statCard = (titleKey, value, sub, valueStyle) =>
      jsxs('div', {
        style: cardStyle,
        children: [
          jsx('div', { style: { fontSize: '11px', color: 'var(--ui-text-secondary)' }, children: tr(titleKey) }),
          jsx('div', {
            style: { fontSize: '20px', fontWeight: 700, marginTop: '4px', color: 'var(--ui-text-primary)', ...(valueStyle || {}) },
            children: value,
          }),
          sub != null
            ? jsx('div', {
                style: { fontSize: '11px', color: 'var(--ui-text-secondary)', marginTop: '4px' },
                children: sub,
              })
            : null,
        ],
      });

    const tokenCard = (titleKey, value) =>
      jsxs('div', {
        style: cardStyle,
        children: [
          jsx('div', { style: { fontSize: '11px', color: 'var(--ui-text-secondary)' }, children: tr(titleKey) }),
          jsx('div', { style: { fontSize: '16px', fontWeight: 700 }, children: fmtInt(value) }),
        ],
      });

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
                children: tr('costs.noticeTitle'),
              }),
              jsx('div', {
                style: { fontSize: '12px', color: 'var(--ui-text-secondary)' },
                children: tr('costs.timeNotice'),
              }),
              jsxs('div', {
                style: { fontSize: '12px', color: 'var(--ui-text-secondary)' },
                children: [
                  tr('costs.notePrefix'),
                  jsx('strong', { children: tr('costs.noteReasoning') }),
                  tr('costs.noteMiddle'),
                  jsx('strong', { children: tr('costs.noteNotAdded') }),
                  tr('costs.noteRest'),
                  tr('costs.reconciliation', {
                    dedup: fmtInt(recon.deduplicated_sessions_count),
                    residual: fmtInt(recon.sessions_with_residual_count),
                    direct: fmtInt(recon.sessions_without_smu_count),
                  }),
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
              statCard(
                'costs.actualTitle',
                formatUsd(costSummary.actual_cost_usd || 0, 'actual', lang),
                tr('costs.actualCount', { n: fmtInt(costSummary.status_counts?.actual || 0), count: costSummary.status_counts?.actual || 0 })
              ),
              statCard(
                'costs.estimatedTitle',
                formatUsd(costSummary.estimated_cost_usd || 0, 'estimated', lang),
                `${tr('costs.estimatedCount', { n: fmtInt(costSummary.status_counts?.estimated || 0), count: costSummary.status_counts?.estimated || 0 })}${
                  costSummary.conflict_slice_count
                    ? tr('costs.conflicts', { n: fmtInt(costSummary.conflict_slice_count) })
                    : ''
                }`
              ),
              statCard(
                'costs.unknownTitle',
                tr('costs.records', { n: fmtInt(costSummary.status_counts?.unknown || 0), count: costSummary.status_counts?.unknown || 0 }),
                tr('costs.unknownTokens', { n: fmtInt(costSummary.unknown_tokens || 0) }),
                { color: 'var(--ui-yellow)' }
              ),
              statCard(
                'costs.includedTitle',
                tr('costs.records', { n: fmtInt(costSummary.status_counts?.included || 0), count: costSummary.status_counts?.included || 0 }),
                tr('costs.includedTokens', { n: fmtInt(costSummary.included_tokens || 0) })
              ),
            ],
          }),

          jsxs('div', {
            style: {
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
              gap: '10px',
            },
            children: [
              tokenCard('tokens.input', costSummary.input_tokens),
              tokenCard('tokens.output', costSummary.output_tokens),
              tokenCard('tokens.cacheRead', costSummary.cache_read_tokens),
              tokenCard('tokens.cacheWrite', costSummary.cache_write_tokens),
              tokenCard('tokens.total', costSummary.total_tokens),
              tokenCard('tokens.reasoning', costSummary.reasoning_tokens),
            ],
          }),

          jsxs('div', {
            style: cardStyle,
            children: [
              sectionTitle('costs.byModelTitle'),
              (costs.by_model || []).length === 0
                ? emptyLine('costs.byModelEmpty')
                : jsx('div', {
                    style: { overflowX: 'auto' },
                    children: jsxs('table', {
                      style: tableStyle,
                      children: [
                        headerRow([
                          'col.model',
                          'col.provider',
                          'col.apiCalls',
                          'col.input',
                          'col.output',
                          'col.cacheReadWrite',
                          'col.totalTokens',
                          'col.reasoningSeparate',
                          'col.costStatus',
                          'col.actualEstimatedUsd',
                        ]),
                        jsx('tbody', {
                          children: (costs.by_model || []).map((row, idx) =>
                            jsxs(
                              'tr',
                              {
                                children: [
                                  jsx('td', { style: tdStyle, children: row.model }),
                                  jsx('td', { style: tdStyle, children: row.billing_provider }),
                                  jsx('td', { style: tdStyle, children: fmtInt(row.api_call_count) }),
                                  jsx('td', { style: tdStyle, children: fmtInt(row.input_tokens) }),
                                  jsx('td', { style: tdStyle, children: fmtInt(row.output_tokens) }),
                                  jsx('td', {
                                    style: tdStyle,
                                    children: `${fmtInt(row.cache_read_tokens)} / ${fmtInt(row.cache_write_tokens)}`,
                                  }),
                                  jsx('td', { style: tdStyle, children: fmtInt(row.total_tokens) }),
                                  jsx('td', { style: tdStyle, children: fmtInt(row.reasoning_tokens) }),
                                  jsx('td', {
                                    style: tdStyle,
                                    children: createBadge(
                                      enumLabel(lang, 'costStatus', row.cost_status),
                                      statusTone(row.cost_status)
                                    ),
                                  }),
                                  jsx('td', {
                                    style: tdStyle,
                                    children:
                                      row.cost_status === 'unknown'
                                        ? tr('usd.unknown')
                                        : row.cost_status === 'included' &&
                                          !(row.actual_cost_usd > 0) &&
                                          !(row.estimated_cost_usd > 0)
                                        ? tr('usd.included')
                                        : `${formatUsd(row.actual_cost_usd, 'actual', lang)} / ${formatUsd(row.estimated_cost_usd, 'estimated', lang)}`,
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
                  sectionTitle('costs.byProviderTitle'),
                  (costs.by_provider || []).length === 0
                    ? emptyLine('costs.noRecords')
                    : jsx('table', {
                        style: tableStyle,
                        children: [
                          headerRow([
                            'col.provider',
                            'col.billingMode',
                            'col.totalTokens',
                            'col.reasoning',
                            'col.unknownRecords',
                          ]),
                          jsx('tbody', {
                            children: (costs.by_provider || []).map((row, idx) =>
                              jsxs(
                                'tr',
                                {
                                  children: [
                                    jsx('td', { style: tdStyle, children: row.billing_provider }),
                                    jsx('td', { style: tdStyle, children: row.billing_mode }),
                                    jsx('td', { style: tdStyle, children: fmtInt(row.total_tokens) }),
                                    jsx('td', { style: tdStyle, children: fmtInt(row.reasoning_tokens) }),
                                    jsx('td', { style: tdStyle, children: fmtInt(row.unknown_slice_count) }),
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
                  sectionTitle('costs.byTaskTitle'),
                  (costs.by_task || []).length === 0
                    ? emptyLine('costs.noRecords')
                    : jsx('table', {
                        style: tableStyle,
                        children: [
                          headerRow([
                            'col.task',
                            'col.apiCalls',
                            'col.totalTokens',
                            'col.reasoning',
                            'col.unknownRecords',
                          ]),
                          jsx('tbody', {
                            children: (costs.by_task || []).map((row, idx) =>
                              jsxs(
                                'tr',
                                {
                                  children: [
                                    jsx('td', { style: tdStyle, children: row.task }),
                                    jsx('td', { style: tdStyle, children: fmtInt(row.api_call_count) }),
                                    jsx('td', { style: tdStyle, children: fmtInt(row.total_tokens) }),
                                    jsx('td', { style: tdStyle, children: fmtInt(row.reasoning_tokens) }),
                                    jsx('td', { style: tdStyle, children: fmtInt(row.unknown_slice_count) }),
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
              sectionTitle('costs.bySessionTitle'),
              (costs.by_session || []).length === 0
                ? emptyLine('costs.bySessionEmpty')
                : jsx('div', {
                    style: { overflowX: 'auto' },
                    children: jsxs('table', {
                      style: tableStyle,
                      children: [
                        headerRow([
                          'col.sessionId',
                          'col.source',
                          'col.model',
                          'col.started',
                          'col.inputOutput',
                          'col.totalTokens',
                          'col.reasoning',
                          'col.costStatus',
                          'col.costUsd',
                          'col.recordOrigin',
                        ]),
                        jsx('tbody', {
                          children: (costs.by_session || []).map((row) =>
                            jsxs(
                              'tr',
                              {
                                children: [
                                  jsx('td', { style: tdStyle, children: row.session_id }),
                                  jsx('td', { style: tdStyle, children: row.source }),
                                  jsx('td', { style: tdStyle, children: row.model }),
                                  jsx('td', { style: tdStyle, children: formatTimestamp(row.started_at, lang) }),
                                  jsx('td', {
                                    style: tdStyle,
                                    children: `${fmtInt(row.input_tokens)} / ${fmtInt(row.output_tokens)}`,
                                  }),
                                  jsx('td', { style: tdStyle, children: fmtInt(row.total_tokens) }),
                                  jsx('td', { style: tdStyle, children: fmtInt(row.reasoning_tokens) }),
                                  jsx('td', {
                                    style: tdStyle,
                                    children: createBadge(
                                      enumLabel(lang, 'costStatus', row.cost_status),
                                      statusTone(row.cost_status)
                                    ),
                                  }),
                                  jsx('td', {
                                    style: tdStyle,
                                    children: formatUsd(row.display_cost_usd, row.cost_status, lang),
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
                children: tr('ops.noticeTitle'),
              }),
              jsx('div', {
                style: { fontSize: '12px', color: 'var(--ui-text-secondary)' },
                children: tr('ops.sideEffectNotice'),
              }),
              jsx('div', {
                style: { fontSize: '12px', color: 'var(--ui-text-secondary)' },
                children: tr('ops.privacyNotice'),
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
                    children: tr('ops.title', { n: fmtInt(operations.total_count || items.length) }),
                  }),
                ],
              }),
              items.length === 0
                ? emptyLine('ops.empty')
                : jsx('div', {
                    style: { overflowX: 'auto' },
                    children: jsxs('table', {
                      style: tableStyle,
                      children: [
                        headerRow([
                          'col.time',
                          'col.sessionId',
                          'col.source',
                          'col.toolWithHint',
                          'col.disposition',
                          'col.structuredOutcome',
                          'col.exitCode',
                          'col.approvalEvidence',
                        ]),
                        jsx('tbody', {
                          children: items.map((op) =>
                            jsxs(
                              'tr',
                              {
                                children: [
                                  jsx('td', { style: tdStyle, children: formatTimestamp(op.timestamp, lang) }),
                                  jsx('td', { style: tdStyle, children: op.session_id }),
                                  jsx('td', { style: tdStyle, children: op.source }),
                                  jsx('td', { style: { ...tdStyle, fontWeight: 600 }, children: op.tool_name }),
                                  jsx('td', { style: tdStyle, children: op.effect_disposition }),
                                  jsx('td', {
                                    style: tdStyle,
                                    children: createBadge(enumLabel(lang, 'outcome', op.outcome), statusTone(op.outcome)),
                                  }),
                                  jsx('td', {
                                    style: tdStyle,
                                    children: op.exit_code != null ? String(op.exit_code) : '-',
                                  }),
                                  jsx('td', {
                                    style: tdStyle,
                                    children: createBadge(
                                      enumLabel(lang, 'approvalKind', op.approval_kind),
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
      const onOff = (flag, onKey = 'common.enabled', offKey = 'common.disabled') => tr(flag ? onKey : offKey);

      const policyRow = (labelKey, value) =>
        jsxs(
          'tr',
          {
            children: [
              jsx('td', { style: tdStyle, children: tr(labelKey) }),
              jsx('td', { style: tdStyle, children: value }),
            ],
          },
          labelKey
        );

      // Known gap keys are translated here; an unknown key from a newer backend is shown verbatim.
      const gapDetail = (key, item) => {
        const catalogKey = `gap.${key}`;
        const known = t(lang, catalogKey);
        if (known !== catalogKey) return known;
        return item?.detail || item?.detail_tr || '';
      };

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
              statCard(
                'approvals.modeTitle',
                policyUnavailable
                  ? tr('approvals.unavailableValue')
                  : String(policy.approval_mode || 'manual').toUpperCase(),
                policyUnavailable
                  ? tr('approvals.unavailableShort')
                  : policy.smart_approval_enabled
                  ? tr('approvals.smartEnabled')
                  : tr('approvals.manualMode'),
                { fontSize: '18px', color: policyUnavailable ? 'var(--ui-yellow)' : 'var(--ui-text-primary)' }
              ),
              statCard(
                'approvals.smartTitle',
                fmtInt(appSummary.smart_auto_count),
                tr('approvals.smartSub'),
                { fontSize: '18px' }
              ),
              statCard(
                'approvals.userTitle',
                fmtInt(appSummary.user_explicit_count),
                tr('approvals.userSub'),
                { fontSize: '18px' }
              ),
              statCard(
                'approvals.blockedTitle',
                fmtInt((appSummary.withdrawn_count || 0) + (appSummary.denied_or_blocked_count || 0)),
                tr('approvals.blockedSub'),
                { fontSize: '18px', color: 'var(--ui-red)' }
              ),
            ],
          }),

          jsxs('div', {
            style: cardStyle,
            children: [
              sectionTitle('approvals.policyTitle'),
              policyUnavailable
                ? jsx('div', {
                    style: { fontSize: '12px', color: 'var(--ui-yellow)' },
                    children: tr('approvals.policyUnavailable'),
                  })
                : jsx('table', {
                    style: tableStyle,
                    children: [
                      headerRow(['col.policySetting', 'col.valueStatus']),
                      jsxs('tbody', {
                        children: [
                          policyRow('policy.approvalMode', String(policy.approval_mode || 'manual')),
                          policyRow('policy.elevated', `${policy.sudo_action || 'ask'} / ${policy.chmod_x_action || 'ask'}`),
                          policyRow(
                            'policy.tirith',
                            tr('policy.tirithValue', {
                              state: onOff(policy.tirith_enabled),
                              failOpen: onOff(policy.tirith_fail_open, 'common.yes', 'common.no'),
                            })
                          ),
                          policyRow(
                            'policy.blocklist',
                            tr('policy.blocklistValue', {
                              state: onOff(policy.website_blocklist_enabled),
                              domains: fmtInt(policy.website_blocklist_domain_count),
                              files: fmtInt(policy.website_blocklist_shared_files_count),
                            })
                          ),
                          policyRow('policy.pii', onOff(policy.redact_pii_logs)),
                          policyRow(
                            'policy.terminal',
                            tr('policy.terminalValue', {
                              backend: policy.terminal_backend || 'local',
                              network: onOff(policy.container_network_enabled, 'common.on', 'common.off'),
                            })
                          ),
                          policyRow(
                            'policy.plugins',
                            tr('policy.pluginsValue', {
                              enabled: fmtInt(policy.enabled_plugins_count),
                              disabled: fmtInt(policy.disabled_plugins_count),
                              mcp: fmtInt(policy.mcp_servers_count),
                            })
                          ),
                        ],
                      }),
                    ],
                  }),
            ],
          }),

          jsxs('div', {
            style: cardStyle,
            children: [
              sectionTitle('approvals.gapsTitle'),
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
                            createBadge(
                              tr(item?.available ? 'gap.available' : 'gap.unavailable'),
                              item?.available ? 'success' : 'warning'
                            ),
                          ],
                        }),
                        jsx('div', {
                          style: { fontSize: '11px', color: 'var(--ui-text-secondary)' },
                          children: gapDetail(key, item),
                        }),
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
              sectionTitle('approvals.eventsTitle'),
              events.length === 0
                ? emptyLine('approvals.eventsEmpty')
                : jsx('div', {
                    style: { overflowX: 'auto' },
                    children: jsxs('table', {
                      style: tableStyle,
                      children: [
                        headerRow([
                          'col.time',
                          'col.sessionId',
                          'col.tool',
                          'col.approvalKind',
                          'col.decision',
                          'col.actorEvidence',
                          'col.operationOutcome',
                        ]),
                        jsx('tbody', {
                          children: events.map((ev) =>
                            jsxs(
                              'tr',
                              {
                                children: [
                                  jsx('td', { style: tdStyle, children: formatTimestamp(ev.timestamp, lang) }),
                                  jsx('td', { style: tdStyle, children: ev.session_id }),
                                  jsx('td', { style: tdStyle, children: ev.tool_name }),
                                  jsx('td', {
                                    style: tdStyle,
                                    children: createBadge(
                                      enumLabel(lang, 'approvalKind', ev.approval_kind),
                                      statusTone(ev.approval_kind)
                                    ),
                                  }),
                                  jsx('td', { style: tdStyle, children: ev.approval_decision }),
                                  jsx('td', { style: tdStyle, children: ev.approval_actor }),
                                  jsx('td', {
                                    style: tdStyle,
                                    children: createBadge(enumLabel(lang, 'outcome', ev.outcome), statusTone(ev.outcome)),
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
      const buttonStyle = (primary) => ({
        display: 'inline-flex',
        alignItems: 'center',
        gap: '6px',
        padding: '6px 12px',
        borderRadius: '6px',
        border: '1px solid var(--ui-stroke-secondary)',
        backgroundColor: primary ? 'var(--ui-accent)' : 'var(--ui-bg-secondary)',
        color: primary ? 'var(--ui-surface-background)' : 'var(--ui-text-primary)',
        cursor: exportState.busy ? 'not-allowed' : 'pointer',
        fontSize: '12px',
        fontWeight: 600,
      });
      const message = exportMessage();
      return jsxs('div', {
        style: { display: 'flex', flexDirection: 'column', gap: '16px' },
        children: [
          jsxs('div', {
            style: cardStyle,
            children: [
              sectionTitle('reports.title', '0 0 8px 0'),
              jsx('p', {
                style: { margin: '0 0 12px 0', fontSize: '12px', color: 'var(--ui-text-secondary)' },
                children: tr('reports.description'),
              }),
              jsxs('div', {
                style: { display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center', marginBottom: '12px' },
                children: [
                  jsxs('label', {
                    style: { fontSize: '12px', display: 'flex', alignItems: 'center', gap: '6px' },
                    children: [
                      tr('reports.scope'),
                      jsxs('select', {
                        value: exportSection,
                        onChange: (e) => setExportSection(e.target?.value || 'all'),
                        style: { ...selectStyle, padding: '6px 10px' },
                        children: [
                          jsx('option', { value: 'all', children: tr('reports.scopeAll') }, 'all'),
                          jsx('option', { value: 'costs', children: tr('reports.scopeCosts') }, 'costs'),
                          jsx('option', { value: 'operations', children: tr('reports.scopeOperations') }, 'operations'),
                          jsx('option', { value: 'approvals', children: tr('reports.scopeApprovals') }, 'approvals'),
                        ],
                      }),
                    ],
                  }),
                  jsxs('button', {
                    type: 'button',
                    onClick: handleChooseFolder,
                    style: { ...buttonStyle(false), cursor: 'pointer', fontWeight: 400 },
                    children: [FolderOpen ? jsx(FolderOpen, { size: 14 }) : null, tr('reports.chooseFolder')],
                  }),
                  jsxs('button', {
                    type: 'button',
                    disabled: exportState.busy,
                    onClick: () => handleExport('json'),
                    style: buttonStyle(true),
                    children: [Download ? jsx(Download, { size: 14 }) : null, tr('reports.exportJson')],
                  }),
                  jsxs('button', {
                    type: 'button',
                    disabled: exportState.busy,
                    onClick: () => handleExport('csv'),
                    style: buttonStyle(false),
                    children: [Download ? jsx(Download, { size: 14 }) : null, tr('reports.exportCsv')],
                  }),
                ],
              }),
              message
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
                    children: message,
                  })
                : null,
            ],
          }),

          jsxs('div', {
            style: { ...cardStyle, backgroundColor: 'var(--ui-bg-secondary)' },
            children: [
              jsx('div', {
                style: { fontWeight: 600, fontSize: '13px', marginBottom: '4px' },
                children: tr('reports.pdfTitle'),
              }),
              jsx('div', {
                style: { fontSize: '12px', color: 'var(--ui-text-secondary)' },
                children: tr('reports.pdfBody'),
              }),
            ],
          }),
        ],
      });
    };

    return jsxs('div', {
      lang,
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
                      children: tr('app.title'),
                    }),
                    createBadge(tr('header.profile', { name: meta.profile_name || activeProfile }), 'neutral'),
                    createBadge(tr('header.readOnly'), 'success'),
                  ],
                }),
                jsx('div', {
                  style: { fontSize: '12px', color: 'var(--ui-text-secondary)', marginTop: '4px' },
                  children: tr('app.subtitle'),
                }),
              ],
            }),
            jsxs('div', {
              style: { display: 'inline-flex', alignItems: 'center', gap: '8px' },
              children: [
                // Compact language selector: Auto / Türkçe / English.
                jsxs('label', {
                  title: tr('lang.title'),
                  style: {
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    fontSize: '12px',
                    color: 'var(--ui-text-secondary)',
                  },
                  children: [
                    tr('lang.label'),
                    jsxs('select', {
                      value: langPref,
                      'aria-label': tr('lang.label'),
                      'data-testid': 'audit-center-language',
                      onChange: (e) => changeLangPref(e.target?.value),
                      style: selectStyle,
                      children: [
                        jsx('option', { value: 'auto', title: tr('lang.autoTitle'), children: tr('lang.auto') }, 'auto'),
                        jsx('option', { value: 'tr', children: LANGUAGE_NAMES.tr }, 'tr'),
                        jsx('option', { value: 'en', children: LANGUAGE_NAMES.en }, 'en'),
                      ],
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
                    snapshotQuery.isFetching ? tr('header.refreshing') : tr('header.refresh'),
                  ],
                }),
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
              children: [SlidersHorizontal ? jsx(SlidersHorizontal, { size: 13 }) : null, tr('filters.label')],
            }),
            jsxs('select', {
              value: String(days),
              onChange: (e) => setDays(Number(e.target?.value || 0)),
              style: selectStyle,
              children: [
                jsx('option', { value: '7', children: tr('filters.days7') }, '7'),
                jsx('option', { value: '30', children: tr('filters.days30') }, '30'),
                jsx('option', { value: '90', children: tr('filters.days90') }, '90'),
                jsx('option', { value: '0', children: tr('filters.allTime') }, '0'),
              ],
            }),
            jsxs('select', {
              value: sourceFilter,
              onChange: (e) => setSourceFilter(e.target?.value || ''),
              style: selectStyle,
              children: [
                jsx('option', { value: '', children: tr('filters.allSources') }, 'all'),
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
                jsx('option', { value: '', children: tr('filters.allModels') }, 'all'),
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
                jsx('option', { value: '', children: tr('filters.allTools') }, 'all'),
                ...(filterOptions.tools || []).map((name) =>
                  jsx('option', { value: name, children: name }, `tool-${name}`)
                ),
              ],
            }),
            jsxs('select', {
              value: costStatusFilter,
              onChange: (e) => setCostStatusFilter(e.target?.value || ''),
              style: selectStyle,
              children: [
                jsx('option', { value: '', children: tr('filters.allCostStatuses') }, 'all'),
                ...['actual', 'estimated', 'included', 'unknown'].map((status) =>
                  jsx('option', { value: status, children: tr(`filters.cost.${status}`) }, status)
                ),
              ],
            }),
            jsxs('select', {
              value: outcomeFilter,
              onChange: (e) => setOutcomeFilter(e.target?.value || ''),
              style: selectStyle,
              children: [
                jsx('option', { value: '', children: tr('filters.allOutcomes') }, 'all'),
                jsx('option', { value: 'result_returned', children: tr('outcome.result_returned') }, 'result_returned'),
                jsx('option', { value: 'error_reported', children: tr('outcome.error_reported') }, 'error_reported'),
                jsx('option', { value: 'blocked', children: tr('filters.outcome.blocked') }, 'blocked'),
                jsx(
                  'option',
                  { value: 'no_result_recorded', children: tr('outcome.no_result_recorded') },
                  'no_result_recorded'
                ),
              ],
            }),
          ],
        }),

        // Section navigation tabs
        jsxs('div', {
          style: { display: 'flex', gap: '8px', borderBottom: '1px solid var(--ui-stroke-secondary)', paddingBottom: '8px' },
          children: [
            { id: 'costs', labelKey: 'tab.costs', icon: Activity },
            { id: 'operations', labelKey: 'tab.operations', icon: FileText },
            { id: 'approvals', labelKey: 'tab.approvals', icon: Lock },
            { id: 'reports', labelKey: 'tab.reports', icon: Download },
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
                children: [IconComp ? jsx(IconComp, { size: 15 }) : null, tr(tab.labelKey)],
              },
              tab.id
            );
          }),
        }),

        // Loading / error / empty-DB states
        snapshotQuery.isLoading
          ? jsx('div', {
              style: cardStyle,
              children: tr('state.loading'),
            })
          : snapshotQuery.isError
          ? jsxs('div', {
              style: { ...cardStyle, color: 'var(--ui-red)' },
              children: [tr('state.apiError'), snapshotQuery.error?.message || tr('state.noData')],
            })
          : meta.db_exists === false
          ? jsx('div', {
              style: cardStyle,
              children: tr('state.noDb'),
            })
          : null,

        // Active tab body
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

// ── Registration ──────────────────────────────────────────────────────────────────────────

export default {
  id: 'audit-center',
  name: 'Audit Center',
  description:
    'Read-only cost/token reconciliation, operation history, permission/approval evidence and safe audit report exports (Turkish / English UI).',
  defaultEnabled: false,
  register(ctx) {
    // A one-key bundle per language lets registration-time code ask the host which of tr/en
    // the app locale resolves to (any other locale falls back to the English bundle).
    try {
      ctx?.i18n?.register?.({
        en: { [APP_LOCALE_PROBE_KEY]: 'en' },
        tr: { [APP_LOCALE_PROBE_KEY]: 'tr' },
      });
    } catch (_e) {
      // Older host without plugin i18n: registration labels use navigator.language.
    }

    const systemLangStore = createSystemLangStore();
    const registrationLang = () =>
      resolveLang(readLanguagePref(ctx), systemLangStore.get(), registrationAppLocale(ctx));

    let disposeLabels = null;
    // Language the sidebar/palette labels were last registered in.
    let labelLang = null;
    const relabel = () => {
      // Only possible when the host hands back disposers; otherwise labels keep their first language.
      if (typeof disposeLabels !== 'function') return;
      disposeLabels();
      disposeLabels = null;
      registerLabels();
    };

    const AuditCenterPage = createAuditCenterComponent(ctx, relabel, systemLangStore);

    const navContribution = (lang) => ({
      area: SIDEBAR_NAV_AREA,
      id: 'audit-center.nav',
      order: 95,
      data: {
        label: t(lang, 'app.title'),
        path: '/audit-center',
        icon: ShieldLock,
        section: 'tools',
      },
    });

    const paletteContribution = (lang) => ({
      area: PALETTE_AREA,
      id: 'audit-center.palette.open',
      order: 95,
      data: {
        label: t(lang, 'palette.open'),
        icon: ShieldLock,
        // Both languages' words, so the command is found whatever the UI language is.
        keywords: ['audit', 'denetim', 'cost', 'maliyet', 'approval', 'onay', 'report', 'rapor', 'security', 'güvenlik'],
        href: '/audit-center',
        onSelect: () => {
          host?.ui?.navigate?.('/audit-center');
        },
      },
    });

    function registerLabels() {
      const lang = registrationLang();
      labelLang = lang;
      if (typeof ctx?.registerMany === 'function') {
        const dispose = ctx.registerMany([navContribution(lang), paletteContribution(lang)]);
        disposeLabels = typeof dispose === 'function' ? dispose : null;
      } else if (typeof ctx?.register === 'function') {
        ctx.register(navContribution(lang));
        ctx.register(paletteContribution(lang));
      }
    }

    const initialLang = registrationLang();
    const routeContribution = {
      area: ROUTES_AREA,
      id: 'audit-center.route',
      render: AuditCenterPage,
      data: {
        path: '/audit-center',
        title: t(initialLang, 'app.title'),
        icon: ShieldLock,
      },
    };

    if (typeof ctx?.registerMany === 'function') {
      ctx.registerMany([routeContribution]);
      registerLabels();
    } else if (typeof ctx?.register === 'function') {
      ctx.register(routeContribution);
      registerLabels();
    } else if (typeof ctx?.contributions?.register === 'function') {
      ctx.contributions.register(ROUTES_AREA, {
        id: 'audit-center.route',
        path: '/audit-center',
        component: AuditCenterPage,
      });
      ctx.contributions.register(SIDEBAR_NAV_AREA, {
        id: 'audit-center.nav',
        label: t(initialLang, 'app.title'),
        path: '/audit-center',
        icon: ShieldLock,
        order: 95,
      });
      ctx.contributions.register(PALETTE_AREA, {
        id: 'audit-center.palette.open',
        title: t(initialLang, 'palette.open'),
        keywords: ['audit', 'denetim', 'cost', 'maliyet', 'approval', 'onay', 'report', 'rapor', 'security', 'güvenlik'],
        action: () => {
          host?.ui?.navigate?.('/audit-center');
        },
      });
    }

    try {
      ctx?.i18n?.onLocaleChange?.(() => relabel());
    } catch (_e) {
      // Older host: no locale-change events.
    }

    // Auto follows the computer's system language. Ask the backend once, without blocking
    // registration; labels registered with the app locale are relabelled if it differs.
    if (labelLang == null) labelLang = initialLang;
    systemLangStore.subscribe(() => {
      const next = registrationLang();
      if (next === labelLang) return;
      relabel();
    });
    fetchPluginJson(ctx, '/locale')
      .then((res) => systemLangStore.set(res?.system_language))
      .catch(() => undefined); // Older backend without /locale: the app locale stays in use.
  },
};
