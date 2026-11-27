// session-board — desktop half: session-row badge + /session-board Kanban page + settings page.
// Plain ESM, no build step. The only imports are @hermes/plugin-sdk + react. Rules live in the backend
// (dashboard/plugin_api.py → session_board_core.rules); the UI only shows the 409 reasons.
//
// The UI is bilingual (Turkish / English): MESSAGES holds the catalogs, t() looks strings up and
// resolveLang() picks the language (setting 'language' = auto|tr|en; auto follows the computer's system
// language that the backend reports as `system_language`, then the app locale). Stored data and identifiers
// (stage / substate / label values, group ids, activity verbs, backend messages) are English
// (docs/english-ids-design.md) and are translated only here, at the presentation boundary. A backend that
// still runs the old version sends Turkish identifiers: LEGACY maps them to English when /board data is read,
// and toBackendBody() maps outgoing ids back to Turkish for it (detected by a missing `system_language`).
// User data (titles, notes, file names, commands, thinking snippets) is never translated.
import * as sdk from '@hermes/plugin-sdk'
import { createContext, Fragment, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const { host } = sdk
const PLUGIN_ID = 'session-board'
const ROUTE = '/session-board'
const QK = ['session-board']

// ── constants (same as session_board_core/rules.py) ────────────────────────────────────────────
export const STAGES = ['idea', 'defined', 'with-ai', 'in-review', 'fixing', 'done']
const STAGE_VAR = {
  idea: '--ui-text-tertiary', defined: '--ui-cyan', 'with-ai': '--ui-blue',
  'in-review': '--ui-purple', fixing: '--ui-orange', done: '--ui-green'
}
export const SUBSTATES = [
  'reading', 'read-not-written', 'writing', 'written-not-tested',
  'awaiting-approval', 'awaiting-info', 'awaiting-access',
  'written-not-reviewed', 'changes-requested', 'approved'
]
export const WAITING = ['awaiting-approval', 'awaiting-info', 'awaiting-access']
export const WAITING_ON_ME = ['awaiting-approval', 'awaiting-info', 'written-not-reviewed']
export const LABELS = {
  delegation: { values: ['human', 'ai-assisted', 'ai-does-human-approves', 'autonomous'] },
  risk: { values: ['low', 'medium', 'high'] },
  verification: { values: ['test', 'visual', 'sources', 'expert'] },
  work_type: { values: ['code', 'research', 'data', 'writing', 'design'] }
}
export const GROUPINGS = ['none', 'work_type', 'delegation', 'risk', 'project'].map(id => ({ id }))
export const LANGUAGES = ['auto', 'tr', 'en']
const REVIEW = 'in-review'
const DEFAULT_STAGE = 'idea'

// ── legacy identifiers ─────────────────────────────────────────────────────────────────────────
// Old Turkish identifier → English identifier (docs/english-ids-design.md). Applied only when /board data and
// persisted filters are read, so a backend that still runs the old version renders correctly. Drop it later.
export const LEGACY = {
  stage: {
    fikir: 'idea', tanimli: 'defined', 'yapay-zekada': 'with-ai', incelemede: 'in-review', duzeltmede: 'fixing', bitti: 'done'
  },
  substate: {
    okunuyor: 'reading', 'okundu-yazilmadi': 'read-not-written', yaziliyor: 'writing',
    'yazildi-test-edilmedi': 'written-not-tested', 'onay-bekliyor': 'awaiting-approval', 'bilgi-bekliyor': 'awaiting-info',
    'erisim-bekliyor': 'awaiting-access', 'yazildi-incelenmedi': 'written-not-reviewed',
    'duzeltme-istendi': 'changes-requested', onaylandi: 'approved'
  },
  value: {
    ben: 'human', 'yz-destekli': 'ai-assisted', 'yz-yapar-ben-onaylarim': 'ai-does-human-approves', otonom: 'autonomous',
    dusuk: 'low', orta: 'medium', yuksek: 'high', test: 'test', goz: 'visual', kaynak: 'sources', uzman: 'expert',
    kod: 'code', arastirma: 'research', veri: 'data', yazi: 'writing', tasarim: 'design'
  },
  group: {
    Okuma: 'read', Kod: 'code', 'Sınama': 'specs', Test: 'test', Belge: 'docs', Git: 'git', Commit: 'commit',
    Derleme: 'build', 'Çalıştırma': 'run', Web: 'web', 'Görsel': 'image', 'Düşünme': 'thinking', Plan: 'plan',
    Soru: 'ask', Ajan: 'agent', 'Hafıza': 'memory', 'Diğer': 'other'
  },
  verb: {
    okuyor: 'reading', 'arıyor': 'searching', 'görsel inceliyor': 'viewing image', 'test yazıyor': 'writing tests',
    'plan yazıyor': 'writing plan', 'tasarım yazıyor': 'writing design', 'doküman yazıyor': 'writing docs',
    'ayar yazıyor': 'writing config', 'arayüz yazıyor': 'writing UI', 'kod yazıyor': 'writing code',
    'dosya yazıyor': 'writing file', 'test koşuyor': 'running tests', derliyor: 'building', kuruyor: 'installing',
    'başlatıyor': 'starting', komut: 'command', 'kod çalıştırıyor': 'running code', 'araştırıyor': 'researching',
    'sayfa okuyor': 'reading page', 'tarayıcıda': 'in browser', 'alt ajan başlatıyor': 'starting subagent',
    'soru soruyor': 'asking', 'skill okuyor': 'reading skill', 'plan güncelliyor': 'updating plan',
    'pano güncelliyor': 'updating board', 'skill güncelliyor': 'updating skill', 'hafıza yazıyor': 'writing memory',
    'düşünüyor': 'thinking', 'yanıt yazıyor': 'replying', 'düşündü': 'thought', 'yanıt yazdı': 'replied',
    'hafıza inceliyor': 'reviewing memory', 'hafıza incelemesi': 'memory review'
  },
  // verb template 'araç: <name>' and item prefixes 'arama: ' / 'pano: '
  prefix: { 'araç: ': 'tool: ', 'arama: ': 'search: ', 'pano: ': 'board: ' },
  backend: {
    'kriter yeniden yazılmalı': 'acceptance criteria must be rewritten',
    "risk yüksekken delegasyon 'otonom' seçilemez": "delegation 'autonomous' is not allowed while risk is 'high'",
    "risk yüksek: oturum 'incelemede' aşamasını atlayamaz": "high risk: the session cannot skip the 'in-review' stage",
    "'bitti' yalnızca kullanıcı onayıyla olur (otomatik geçiş için risk düşük + doğrulama test + geçen testler gerekir)":
      "'done' needs user approval (an automatic move needs low risk + test verification + passing tests)"
  }
}

// ── i18n: catalogs ─────────────────────────────────────────────────────────────────────────────
// Group id → English label; the identifiers match session_board_core/activity.GROUPS.
const EN_GROUP = {
  read: 'Read', code: 'Code', specs: 'Specs', test: 'Test', docs: 'Docs', git: 'Git', commit: 'Commit',
  build: 'Build', run: 'Run', web: 'Web', image: 'Image', thinking: 'Thinking', plan: 'Plan',
  ask: 'Ask', agent: 'Agent', memory: 'Memory', other: 'Other'
}
const TR_GROUP = {
  read: 'Okuma', code: 'Kod', specs: 'Sınama', test: 'Test', docs: 'Belge', git: 'Git', commit: 'Commit',
  build: 'Derleme', run: 'Çalıştırma', web: 'Web', image: 'Görsel', thinking: 'Düşünme', plan: 'Plan',
  ask: 'Soru', agent: 'Ajan', memory: 'Hafıza', other: 'Diğer'
}
// Stored activity verb (activity.describe / edit_verb / _command, deriver.py) → Turkish; English shows the verb.
const TR_VERB = {
  reading: 'okuyor', searching: 'arıyor', 'viewing image': 'görsel inceliyor', 'writing tests': 'test yazıyor',
  'writing plan': 'plan yazıyor', 'writing design': 'tasarım yazıyor', 'writing docs': 'doküman yazıyor',
  'writing config': 'ayar yazıyor', 'writing UI': 'arayüz yazıyor', 'writing code': 'kod yazıyor',
  'writing file': 'dosya yazıyor', 'running tests': 'test koşuyor', building: 'derliyor', installing: 'kuruyor',
  starting: 'başlatıyor', command: 'komut', 'running code': 'kod çalıştırıyor', researching: 'araştırıyor',
  'reading page': 'sayfa okuyor', 'in browser': 'tarayıcıda', 'starting subagent': 'alt ajan başlatıyor',
  asking: 'soru soruyor', 'reading skill': 'skill okuyor', 'updating plan': 'plan güncelliyor',
  'updating board': 'pano güncelliyor', 'updating skill': 'skill güncelliyor', 'writing memory': 'hafıza yazıyor',
  thinking: 'düşünüyor', replying: 'yanıt yazıyor', thought: 'düşündü', replied: 'yanıt yazdı',
  'reviewing memory': 'hafıza inceliyor', 'memory review': 'hafıza incelemesi'
}
// Known backend messages (rules.py, store.py): canonical English → Turkish; English shows them as is.
const TR_BACKEND = {
  'acceptance criteria must be rewritten': 'kriter yeniden yazılmalı',
  "delegation 'autonomous' is not allowed while risk is 'high'": "risk yüksekken delegasyon 'otonom' seçilemez",
  "high risk: the session cannot skip the 'in-review' stage": "risk yüksek: oturum 'İncelemede' aşamasını atlayamaz",
  "'done' needs user approval (an automatic move needs low risk + test verification + passing tests)":
    "'Bitti' yalnızca kullanıcı onayıyla olur (otomatik geçiş için risk düşük + doğrulama test + geçen testler gerekir)"
}
// English display: the same messages with the column / label names instead of the raw ids (backend text unchanged).
const EN_BACKEND = {
  'acceptance criteria must be rewritten': 'acceptance criteria must be rewritten',
  "delegation 'autonomous' is not allowed while risk is 'high'": "delegation 'Autonomous' is not allowed while risk is 'High'",
  "high risk: the session cannot skip the 'in-review' stage": "high risk: the session cannot skip the 'In review' stage",
  "'done' needs user approval (an automatic move needs low risk + test verification + passing tests)":
    "'Done' needs user approval (an automatic move needs low risk + test verification + passing tests)"
}
const REWRITE_NOTE = 'acceptance criteria must be rewritten'  // rules.REWRITE_NOTE (stored card note)
const identity = map => Object.fromEntries(Object.keys(map).map(k => [k, k]))

export const MESSAGES = {
  tr: {
    stage: {
      idea: 'Fikir', defined: 'Tanımlı', 'with-ai': 'Yapay zekâda',
      'in-review': 'İncelemede', fixing: 'Düzeltmede', done: 'Bitti'
    },
    substateShort: {
      reading: 'okuyor', 'read-not-written': 'okundu', writing: 'yazıyor', 'written-not-tested': 'test yok',
      'awaiting-approval': 'onay?', 'awaiting-info': 'bilgi?', 'awaiting-access': 'erişim?',
      'written-not-reviewed': 'incele', 'changes-requested': 'düzelt', approved: 'onaylı'
    },
    substateLong: {
      reading: 'okunuyor', 'read-not-written': 'okundu, yazılmadı', writing: 'yazılıyor',
      'written-not-tested': 'yazıldı, test edilmedi', 'awaiting-approval': 'onay bekliyor',
      'awaiting-info': 'bilgi bekliyor', 'awaiting-access': 'erişim bekliyor',
      'written-not-reviewed': 'yazıldı, incelenmedi', 'changes-requested': 'düzeltme istendi', approved: 'onaylandı'
    },
    value: {
      human: 'ben', 'ai-assisted': 'yz destekli', 'ai-does-human-approves': 'yz yapar, ben onaylarım', autonomous: 'otonom',
      low: 'düşük', medium: 'orta', high: 'yüksek', test: 'test', visual: 'göz', sources: 'kaynak', expert: 'uzman',
      code: 'kod', research: 'araştırma', data: 'veri', writing: 'yazı', design: 'tasarım'
    },
    labelTitle: { delegation: 'Delegasyon', risk: 'Risk', verification: 'Doğrulama', work_type: 'İş türü' },
    grouping: { none: 'Yok', work_type: 'İş türü', delegation: 'Delegasyon', risk: 'Risk', project: 'Proje' },
    group: TR_GROUP,
    verb: TR_VERB,
    backend: TR_BACKEND,
    // Parameterised backend messages; matched in either language and re-rendered in the active one.
    backendPattern: {
      unknownStage: 'bilinmeyen aşama: {value}',
      unknownSubstate: 'bilinmeyen alt durum: {value}',
      unknownLabel: 'bilinmeyen etiket: {value}',
      invalidValue: '{key} için geçersiz değer: {value} (geçerli: {valid})',
      unknownSetting: 'bilinmeyen ayar: {key}',
      mustBool: '{key} true/false olmalı',
      mustList: '{key} bir metin listesi olmalı',
      mustPositive: '{key} pozitif bir sayı olmalı',
      mustOneOf: '{key} şunlardan biri olmalı: {valid}'
    },
    subagent: {
      running: 'çalışıyor', completed: 'tamamlandı', failed: 'başarısız', interrupted: 'kesildi', unknown: 'bilinmiyor'
    },
    unit: { s: 'sn', min: 'dk', h: 'sa', d: 'g' },
    settings: {
      loadError: 'Ayarlar yüklenemedi: {error}',
      saved: 'Kaydedildi.',
      error: 'Hata: {error}',
      wip: 'İncelemede WIP limiti',
      wipHint: 'Aşılınca kolon başlığı uyarı rengine döner.',
      stale: 'Süre eşiği (dakika)',
      staleHint: '"okundu, yazılmadı" durumunda bu süreden uzun kalan oturum işaretlenir.',
      readTools: 'Okuma araçları',
      readToolsHint: 'Satır başına bir araç adı.',
      writeTools: 'Yazma araçları',
      writeToolsHint: 'Dosya yazma / düzenleme / komut çalıştırma.',
      testPatterns: 'Test / doğrulama komut desenleri',
      testPatternsHint: 'Satır başına bir düzenli ifade; terminal komutuyla eşleşir.',
      defaultGrouping: 'Varsayılan gruplama',
      badgeText: 'Rozet metni',
      badgeTextHint: 'Uzun: anlık işte dosya / hedef de yazılır ("test yazıyor: test_api.py").',
      short: 'Kısa',
      long: 'Uzun',
      badgeActivity: 'Rozette anlık iş',
      badgeActivityHint: 'Ajan çalışırken alt durum yerine ne yaptığını gösterir; bekleme ve inceleme durumları önde kalır.',
      on: 'Açık',
      off: 'Kapalı',
      language: 'Language / Dil',
      languageHint: 'Otomatik: bilgisayarın sistem dilini izler.',
      langAuto: 'Otomatik',
      langTr: 'Türkçe',
      langEn: 'English',
      save: 'Kaydet'
    },
    decimal: ',',
    justNow: 'az önce',
    ago: '{d} önce',
    unclassified: 'sınıflandırılmamış',
    unclassifiedTitle: 'Sınıflandırılmamış',
    unclassifiedSession: 'Sınıflandırılmamış oturum',
    menuHint: 'Menüden aşama ya da alt durum seçebilirsin.',
    unknownError: 'bilinmeyen hata',
    noProject: '— proje yok',
    noLabel: '— etiket yok',
    tipStage: 'Aşama: {stage}',
    tipLabels: 'Etiketler: {labels}',
    tipRounds: 'Tur: {n} · durumda {d}',
    tipNote: 'Not: {note}',
    tipPurpose: 'Neden: {purpose}',
    tipManual: 'Elle ayarlandı (sonraki mesaja kadar otomatik güncelleme yok)',
    tipNow: 'Şu an: {text}',
    tipLast: 'Son: {text}',
    stale: '⚠ 15 dk+ okundu, yazılmadı',
    plan: 'Plan {done}/{total}',
    planDone: 'Plan tamam {done}/{total}',
    planDoneShort: 'tamam {done}/{total}',
    turnSummary: 'Bu tur: {parts}',
    files: '{n} dosya',
    tools: '{n} araç',
    test: 'test',
    toolVerb: 'araç: {name}',
    itemSearch: 'arama: {text}',
    itemBoard: 'pano: {text}',
    subStatus: 'Durum: {status}',
    subRole: 'rol: {role}',
    subSummary: 'Özet: {summary}',
    subagents: 'Alt ajanlar {done}/{total}',
    subagentsRunning: '{n} alt ajan çalışıyor',
    showLess: 'daha az',
    more: '+{n} daha',
    menuHeader: '{stage} · tur {n}',
    round: 'tur {n}',
    sectionStage: 'Aşama',
    sectionSubstate: 'Alt durum',
    actions: '{n} işlem',
    recentActions: 'Son işlemler · {summary}',
    olderActions: '+{n} eski işlem',
    moreGroups: '+{n} grup daha ({list})',
    agentPill: 'ajan',
    clearFilters: 'Filtreleri temizle',
    lastActivity: 'son: {text} · {ago}',
    rejected: 'Reddedildi: {reason}',
    modelTool: 'Model · son araç',
    timeInState: 'Bu durumda geçen süre',
    archivedTag: 'arşivli',
    wipLimit: 'WIP limiti {n}',
    wipOver: 'WIP limiti {n} aşıldı',
    sessions: '{shown}/{total} oturum',
    search: 'Ara…',
    waitingOnMe: 'Beni bekleyenler',
    waitingOnMeTitle: 'onay bekliyor, bilgi bekliyor, yazıldı-incelenmedi',
    filters: 'Filtreler',
    filtersN: 'Filtreler ({n})',
    groupBy: 'Grupla',
    hideUnclassified: 'Sınıflandırılmamışları gizle',
    showArchived: 'Arşivlenenler',
    boardError: 'Pano yüklenemedi: {error}',
    backendHint: "Arka uç için: hermes plugins enable session-board, ardından gateway'i yeniden başlat.",
    loading: 'Yükleniyor…',
    navLabel: 'Kanban',
    pageTitle: 'Kanban',
    paletteLabel: 'Kanban: oturum panosunu aç',
    filesTab: 'Oturum dosyaları',
    filesEmpty: 'Bu oturumda henüz dosya üretilmedi',
    filesNoSession: 'Bir oturum aç',
    filesGone: 'Dosya artık yok',
    filesOpen: "VS Code'da aç",
    filesOpenFailed: "Dosya VS Code'da açılamadı",
    fileKind: { created: 'yeni', edited: 'düzenlendi', media: 'paylaşıldı' },
    procsTab: 'Arka plan',
    projTab: 'Proje sohbetleri',
    projHeader: 'Proje sohbetleri',
    projEmpty: 'Bu projede sohbet yok.',
    projPick: 'Proje seç',
    projFollowHint: 'Bu sekme hep Ev sohbetlerini gösterir; seçtiğin proje kendi sekmesinde açılır.',
    projOpenTab: 'Sekmede aç…',
    projOpenWindow: 'Pencerede aç…',
    projOpenWindowHint: 'Seçilen proje, sol çubuğu o projede olan yeni bir Hermes penceresinde açılır; bu pencere Ev de kalır.',
    projWindowAlready: 'Bu proje zaten açık bir pencerede.',
    projWindowHomeAlready: 'Ev zaten açık bir pencerede.',
    projWindowFailed: 'Yeni pencere açılamadı.',
    projGone: 'Bu proje artık yok ya da arşivlendi.',
    projUntitled: 'Adsız sohbet',
    projNewChat: 'Yeni sohbet',
    projNewChatHint: 'Bu projede yeni sohbet aç',
    projNewChatBlocked: 'Yeni sohbet sol çubukta girdiğin projede açılır. Bu projede açmak için önce sol çubukta bu projeye gir.',
    projNewProject: 'Yeni proje',
    projHome: 'Ev',
    projHomeHint: 'Hiçbir projeye ait olmayan sohbetler (sol çubuktaki Home)',
    projDelete: 'Sohbeti sil',
    projDeleteConfirm: 'Silinsin mi?',
    projDeleteYes: 'Sil',
    projDeleting: 'Siliniyor…',
    projDeleteFailed: 'Sohbet silinemedi',
    projName: 'Proje adı',
    projPath: 'Klasör',
    projCreate: 'Oluştur',
    projCancel: 'Vazgeç',
    projCreating: 'Oluşturuluyor…',
    procsEmpty: 'Arka planda çalışan iş yok',
    procState: { running: 'çalışıyor', exited: 'bitti', stopped: 'durduruldu', unknown: 'bilinmiyor' },
    procsOpen: 'Aç :{port}',
    procsHeader: 'Tüm sohbetler',
    procsRunningCount: '{n} çalışıyor',
    procsFilterAll: 'Hepsi',
    procsFilterMine: 'Bu sohbet',
    procsGroupRunning: 'Çalışıyor',
    procsGroupDone: 'Son bitenler',
    procsCurrent: 'bu sohbet',
    procsSince: '{dur} · başlangıç {time}',
    procsFooter: 'Biten işler 30 dakika listede kalır.',
    procsBadge: '{n} arka plan işi çalışıyor',
    procsBadgeOne: '1 arka plan işi çalışıyor',
    procsStop: 'Durdur',
    procsStopFailed: 'İş durdurulamadı'
  },
  en: {
    stage: {
      idea: 'Idea', defined: 'Defined', 'with-ai': 'With AI',
      'in-review': 'In review', fixing: 'Fixing', done: 'Done'
    },
    substateShort: {
      reading: 'reading', 'read-not-written': 'read', writing: 'writing', 'written-not-tested': 'untested',
      'awaiting-approval': 'approve?', 'awaiting-info': 'info?', 'awaiting-access': 'access?',
      'written-not-reviewed': 'review', 'changes-requested': 'fix', approved: 'approved'
    },
    substateLong: {
      reading: 'reading', 'read-not-written': 'read, not written', writing: 'writing',
      'written-not-tested': 'written, not tested', 'awaiting-approval': 'awaiting approval',
      'awaiting-info': 'awaiting info', 'awaiting-access': 'awaiting access',
      'written-not-reviewed': 'written, not reviewed', 'changes-requested': 'fix requested', approved: 'approved'
    },
    value: {
      human: 'me', 'ai-assisted': 'AI-assisted', 'ai-does-human-approves': 'AI does, I approve', autonomous: 'autonomous',
      low: 'low', medium: 'medium', high: 'high', test: 'test', visual: 'by eye', sources: 'sources', expert: 'expert',
      code: 'code', research: 'research', data: 'data', writing: 'writing', design: 'design'
    },
    labelTitle: { delegation: 'Delegation', risk: 'Risk', verification: 'Verification', work_type: 'Work type' },
    grouping: { none: 'None', work_type: 'Work type', delegation: 'Delegation', risk: 'Risk', project: 'Project' },
    group: EN_GROUP,
    verb: identity(TR_VERB),
    backend: EN_BACKEND,
    backendPattern: {
      unknownStage: 'unknown stage: {value}',
      unknownSubstate: 'unknown substate: {value}',
      unknownLabel: 'unknown label: {value}',
      invalidValue: 'invalid value for {key}: {value} (valid: {valid})',
      unknownSetting: 'unknown setting: {key}',
      mustBool: '{key} must be true/false',
      mustList: '{key} must be a list of strings',
      mustPositive: '{key} must be a positive number',
      mustOneOf: '{key} must be one of: {valid}'
    },
    subagent: {
      running: 'running', completed: 'completed', failed: 'failed', interrupted: 'interrupted', unknown: 'unknown'
    },
    unit: { s: 's', min: 'min', h: 'h', d: 'd' },
    settings: {
      loadError: 'Could not load settings: {error}',
      saved: 'Saved.',
      error: 'Error: {error}',
      wip: 'WIP limit for In review',
      wipHint: 'When exceeded, the column header turns to the warning color.',
      stale: 'Staleness threshold (minutes)',
      staleHint: 'A session that stays in "read, not written" longer than this is flagged.',
      readTools: 'Read tools',
      readToolsHint: 'One tool name per line.',
      writeTools: 'Write tools',
      writeToolsHint: 'File writes / edits / running commands.',
      testPatterns: 'Test / verification command patterns',
      testPatternsHint: 'One regular expression per line; matched against the terminal command.',
      defaultGrouping: 'Default grouping',
      badgeText: 'Badge text',
      badgeTextHint: 'Long: the live activity also shows the file / target ("writing tests: test_api.py").',
      short: 'Short',
      long: 'Long',
      badgeActivity: 'Live activity on the badge',
      badgeActivityHint: 'While the agent works, shows what it is doing instead of the substate; waiting and review states stay in front.',
      on: 'On',
      off: 'Off',
      language: 'Language / Dil',
      languageHint: "Auto: follows the computer's system language.",
      langAuto: 'Auto',
      langTr: 'Türkçe',
      langEn: 'English',
      save: 'Save'
    },
    decimal: '.',
    justNow: 'just now',
    ago: '{d} ago',
    unclassified: 'unclassified',
    unclassifiedTitle: 'Unclassified',
    unclassifiedSession: 'Unclassified session',
    menuHint: 'Pick a stage or substate from the menu.',
    unknownError: 'unknown error',
    noProject: '— no project',
    noLabel: '— no label',
    tipStage: 'Stage: {stage}',
    tipLabels: 'Labels: {labels}',
    tipRounds: 'Rounds: {n} · in state {d}',
    tipNote: 'Note: {note}',
    tipPurpose: 'Why: {purpose}',
    tipManual: 'Set manually (no automatic updates until the next message)',
    tipNow: 'Now: {text}',
    tipLast: 'Last: {text}',
    stale: '⚠ read 15+ min, nothing written',
    plan: 'Plan {done}/{total}',
    planDone: 'Plan done {done}/{total}',
    planDoneShort: 'done {done}/{total}',
    turnSummary: 'This turn: {parts}',
    files: '{n} files',
    tools: '{n} tools',
    test: 'test',
    toolVerb: 'tool: {name}',
    itemSearch: 'search: {text}',
    itemBoard: 'board: {text}',
    subStatus: 'Status: {status}',
    subRole: 'role: {role}',
    subSummary: 'Summary: {summary}',
    subagents: 'Subagents {done}/{total}',
    subagentsRunning: '{n} subagents running',
    showLess: 'show less',
    more: '+{n} more',
    menuHeader: '{stage} · round {n}',
    round: 'round {n}',
    sectionStage: 'Stage',
    sectionSubstate: 'Substate',
    actions: '{n} actions',
    recentActions: 'Recent actions · {summary}',
    olderActions: '+{n} older actions',
    moreGroups: '+{n} more groups ({list})',
    agentPill: 'agent',
    clearFilters: 'Clear filters',
    lastActivity: 'last: {text} · {ago}',
    rejected: 'Rejected: {reason}',
    modelTool: 'Model · last tool',
    timeInState: 'Time in this state',
    archivedTag: 'archived',
    wipLimit: 'WIP limit {n}',
    wipOver: 'WIP limit {n} exceeded',
    sessions: '{shown}/{total} sessions',
    search: 'Search…',
    waitingOnMe: 'Waiting on me',
    waitingOnMeTitle: 'awaiting approval, awaiting info, written-not-reviewed',
    filters: 'Filters',
    filtersN: 'Filters ({n})',
    groupBy: 'Group by',
    hideUnclassified: 'Hide unclassified',
    showArchived: 'Archived',
    boardError: 'Could not load the board: {error}',
    backendHint: 'For the backend: hermes plugins enable session-board, then restart the gateway.',
    loading: 'Loading…',
    navLabel: 'Kanban',
    pageTitle: 'Kanban',
    paletteLabel: 'Kanban: open the session board',
    filesTab: 'Session files',
    filesEmpty: 'No files produced in this session yet',
    filesNoSession: 'Open a session',
    filesGone: 'File no longer exists',
    filesOpen: 'Open in VS Code',
    filesOpenFailed: 'Could not open the file in VS Code',
    fileKind: { created: 'new', edited: 'edited', media: 'shared' },
    procsTab: 'Background',
    projTab: 'Project chats',
    projHeader: 'Project chats',
    projEmpty: 'No chats in this project.',
    projPick: 'Pick a project',
    projFollowHint: 'This tab always shows Home; a project you pick opens in its own tab.',
    projOpenTab: 'Open in tab…',
    projOpenWindow: 'Open in window…',
    projOpenWindowHint: 'The project opens in a new Hermes window whose sidebar is inside it; this window stays at Home.',
    projWindowAlready: 'This project is already open in a window.',
    projWindowHomeAlready: 'Home is already open in a window.',
    projWindowFailed: 'Could not open a new window.',
    projGone: 'This project no longer exists or was archived.',
    projUntitled: 'Untitled chat',
    projNewChat: 'New chat',
    projNewChatHint: 'Start a new chat in this project',
    projNewChatBlocked: 'New chats open in the project you entered in the sidebar. Enter this project in the sidebar to start one here.',
    projNewProject: 'New project',
    projHome: 'Home',
    projHomeHint: 'Chats that belong to no project (Home in the sidebar)',
    projDelete: 'Delete chat',
    projDeleteConfirm: 'Delete it?',
    projDeleteYes: 'Delete',
    projDeleting: 'Deleting…',
    projDeleteFailed: 'Could not delete the chat',
    projName: 'Project name',
    projPath: 'Folder',
    projCreate: 'Create',
    projCancel: 'Cancel',
    projCreating: 'Creating…',
    procsEmpty: 'No background processes',
    procState: { running: 'running', exited: 'done', stopped: 'stopped', unknown: 'unknown' },
    procsOpen: 'Open :{port}',
    procsHeader: 'All sessions',
    procsRunningCount: '{n} running',
    procsFilterAll: 'All',
    procsFilterMine: 'This session',
    procsGroupRunning: 'Running',
    procsGroupDone: 'Recently finished',
    procsCurrent: 'this session',
    procsSince: '{dur} · since {time}',
    procsFooter: 'Finished processes stay listed for 30 minutes.',
    procsBadge: '{n} background processes running',
    procsBadgeOne: '1 background process running',
    procsStop: 'Stop',
    procsStopFailed: 'Could not stop the process'
  }
}

export const DEFAULT_LANG = 'en'
const has = (obj, key) => obj != null && Object.prototype.hasOwnProperty.call(obj, key)

// Flat keys ('loading') or one namespace level ('settings.save', 'stage.in-review'); split at the first dot only,
// so identifiers that contain dots still resolve inside a namespace.
function lookup(catalog, key) {
  if (!catalog) return undefined
  if (has(catalog, key) && typeof catalog[key] === 'string') return catalog[key]
  const i = key.indexOf('.')
  if (i > 0) {
    const ns = catalog[key.slice(0, i)]
    const rest = key.slice(i + 1)
    if (ns && typeof ns === 'object' && has(ns, rest) && typeof ns[rest] === 'string') return ns[rest]
  }
  return undefined
}

const fill = (text, vars) => (vars ? text.replace(/\{(\w+)\}/g, (m, name) => (has(vars, name) && vars[name] != null ? String(vars[name]) : m)) : text)

// t(lang, key, vars): active language → English → the key itself; `{name}` placeholders take vars.name.
export function t(lang, key, vars) {
  const text = lookup(MESSAGES[lang], key) ?? lookup(MESSAGES[DEFAULT_LANG], key) ?? key
  return fill(text, vars)
}

// Identifier → label in a namespace; unknown identifiers fall back to English, then to the raw identifier.
function pick(lang, ns, id) {
  if (id == null) return ''
  const v = MESSAGES[lang]?.[ns]
  if (has(v, id)) return v[id]
  const en = MESSAGES[DEFAULT_LANG][ns]
  return has(en, id) ? en[id] : String(id)
}

// Locale-ish value ('tr', 'tr-TR', 'en-US', …) → 'tr' | 'en'; empty → null.
const langOf = value => {
  const s = String(value ?? '').trim().toLowerCase()
  return s ? (s.startsWith('tr') ? 'tr' : 'en') : null
}

// pref 'tr' | 'en' wins; Auto → the computer's system language reported by the backend (`system_language`);
// an old backend without it → the app locale (callers pass useI18n().locale ?? navigator.language) → 'en'.
export function resolveLang(pref, systemLang, appLocale) {
  if (pref === 'tr' || pref === 'en') return pref
  return langOf(systemLang) ?? langOf(appLocale) ?? 'en'
}

export const stageLabel = (stage, lang = DEFAULT_LANG) => pick(lang, 'stage', stage)
export const substateLabel = (substate, mode = 'short', lang = DEFAULT_LANG) =>
  pick(lang, mode === 'long' ? 'substateLong' : 'substateShort', substate)
export const valueLabel = (value, lang = DEFAULT_LANG) => pick(lang, 'value', value)
export const labelTitle = (key, lang = DEFAULT_LANG) => pick(lang, 'labelTitle', key)
export const groupLabel = (group, lang = DEFAULT_LANG) => pick(lang, 'group', group)
export const groupingOptions = (lang = DEFAULT_LANG) => GROUPINGS.map(g => ({ id: g.id, label: pick(lang, 'grouping', g.id) }))

// Stored activity verb → label. 'tool: <name>' is a template; 'git <sub>' and unknown verbs stay verbatim.
export function verbLabel(verb, lang = DEFAULT_LANG) {
  const v = String(verb ?? '')
  if (has(TR_VERB, v)) return pick(lang, 'verb', v)
  const tool = v.match(/^tool: (.+)$/s)
  return tool ? t(lang, 'toolVerb', { name: tool[1] }) : v
}

const boardTarget = (target, lang) => (SUBSTATES.includes(target) ? substateLabel(target, 'long', lang) : target)

// Timeline / group item text (activity._item_text): a verb, 'search: …', 'board: …' or user data (verbatim).
export function itemText(text, lang = DEFAULT_LANG) {
  const s = String(text ?? '')
  if (s.startsWith('search: ')) return t(lang, 'itemSearch', { text: s.slice(8) })
  if (s.startsWith('board: ')) return t(lang, 'itemBoard', { text: boardTarget(s.slice(7), lang) })
  return verbLabel(s, lang)
}

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const templateRe = template => new RegExp(`^${template.split(/(\{\w+\})/).map(part => {
  const m = part.match(/^\{(\w+)\}$/)
  return m ? `(?<${m[1]}>.*?)` : escapeRe(part)
}).join('')}$`, 's')

// Known backend message (in either language) → the active language; unknown text is returned verbatim.
export function backendText(message, lang = DEFAULT_LANG) {
  if (message == null) return ''
  const s = String(message)
  const canonical = has(LEGACY.backend, s) ? LEGACY.backend[s] : s
  for (const key of Object.keys(TR_BACKEND)) {
    if (canonical === key || s === TR_BACKEND[key] || s === EN_BACKEND[key]) return pick(lang, 'backend', key)
  }
  for (const key of Object.keys(MESSAGES.tr.backendPattern)) {
    for (const source of ['tr', 'en']) {
      const m = s.match(templateRe(MESSAGES[source].backendPattern[key]))
      if (m) return t(lang, `backendPattern.${key}`, m.groups)
    }
  }
  return s
}

// ── legacy normalization (old backend: Turkish identifiers → English) ──────────────────────────
const fromLegacy = (ns, value) => (typeof value === 'string' && has(LEGACY[ns], value) ? LEGACY[ns][value] : value)
const mapValues = (obj, fn) => (obj && typeof obj === 'object' ? Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, fn(v)])) : obj)

// Stored verb / item text / subagent last tool: '<verb>', '<verb>: <target>', 'araç: x', 'arama: x', 'pano: <substate>'.
export function legacyText(text) {
  if (typeof text !== 'string') return text
  if (has(LEGACY.verb, text)) return LEGACY.verb[text]
  for (const [old, now] of Object.entries(LEGACY.prefix)) {
    if (text.startsWith(old)) text = now + text.slice(old.length)
  }
  if (text.startsWith('board: ')) return `board: ${fromLegacy('substate', text.slice(7))}`
  const i = text.indexOf(': ')
  if (i > 0 && has(LEGACY.verb, text.slice(0, i))) return `${LEGACY.verb[text.slice(0, i)]}${text.slice(i)}`
  return text
}

function normalizeActivity(a) {
  if (!a || typeof a !== 'object') return a
  // review: the target is the '<verb>: <target>' label of the review's current tool (like a subagent last tool)
  const target = a.kind === 'board' ? fromLegacy('substate', a.target) : a.kind === 'review' ? legacyText(a.target) : a.target
  return { ...a, verb: legacyText(a.verb), group: fromLegacy('group', a.group), target }
}

function normalizeGroups(g) {
  if (!g || typeof g !== 'object') return g
  const item = it => ({ ...it, group: fromLegacy('group', it.group), text: legacyText(it.text) })
  return {
    ...g,
    ...(Array.isArray(g.groups) ? { groups: g.groups.map(x => ({ ...x, group: fromLegacy('group', x.group), items: (x.items || []).map(item) })) } : {}),
    ...(Array.isArray(g.hidden) ? { hidden: g.hidden.map(x => ({ ...x, group: fromLegacy('group', x.group) })) } : {}),
    ...(Array.isArray(g.timeline) ? { timeline: g.timeline.map(item) } : {})
  }
}

// One card with English identifiers whatever the backend version (idempotent).
export function normalizeCard(card) {
  if (!card || typeof card !== 'object') return card
  const out = { ...card, stage: fromLegacy('stage', card.stage), substate: fromLegacy('substate', card.substate),
    note: fromLegacy('backend', card.note) }
  for (const key of Object.keys(LABELS)) out[key] = fromLegacy('value', card[key])
  if (card.activity) out.activity = normalizeActivity(card.activity)
  if (Array.isArray(card.log)) out.log = card.log.map(normalizeActivity)
  if (card.groups) out.groups = normalizeGroups(card.groups)
  return out
}

// /board response → English identifiers (cards, activity groups, subagent last tools). Used as useQuery `select`.
export function normalizeBoard(data) {
  if (!data || typeof data !== 'object') return data
  return {
    ...data,
    cards: mapValues(data.cards, normalizeCard),
    subagents: mapValues(data.subagents, list => (Array.isArray(list) ? list.map(r => ({ ...r, last_tool: legacyText(r.last_tool) })) : list))
  }
}

// ── old backend: outgoing requests ─────────────────────────────────────────────────────────────
// A backend still on the old version (gateway not restarted) rejects English ids (409 'unknown stage'). A current
// backend always sends `system_language` (null when unknown) in /board and /settings; without it the backend is
// treated as legacy and outgoing stage / substate / label ids are mapped back to the old Turkish ones.
const reverse = map => Object.fromEntries(Object.entries(map).map(([old, now]) => [now, old]))
const TO_LEGACY = { stage: reverse(LEGACY.stage), substate: reverse(LEGACY.substate), value: reverse(LEGACY.value) }
let legacyBackend = false

export const isLegacyBackend = data => !!data && typeof data === 'object' && !('system_language' in data)

// Record the backend version from a /board or /settings response.
export function noteBackend(data) {
  if (data && typeof data === 'object') legacyBackend = isLegacyBackend(data)
}

export function toBackendBody(body, legacy = legacyBackend) {
  if (!legacy || !body || typeof body !== 'object') return body
  const to = (ns, v) => (typeof v === 'string' && has(TO_LEGACY[ns], v) ? TO_LEGACY[ns][v] : v)
  const out = { ...body }
  if ('stage' in out) out.stage = to('stage', out.stage)
  if ('substate' in out) out.substate = to('substate', out.substate)
  for (const key of Object.keys(LABELS)) if (key in out) out[key] = to('value', out[key])
  return out
}

// Filters persisted by an older version hold Turkish substate / label ids.
export function normalizeFilters(f) {
  const base = f && typeof f === 'object' ? f : {}
  return {
    ...base,
    substates: (Array.isArray(base.substates) ? base.substates : []).map(s => fromLegacy('substate', s)),
    labels: Object.fromEntries(Object.entries(base.labels && typeof base.labels === 'object' ? base.labels : {})
      .map(([k, list]) => [k, (Array.isArray(list) ? list : []).map(v => fromLegacy('value', v))]))
  }
}

// ── pure helpers (tests/desktop_smoke.test.mjs) ────────────────────────────────────────────────
const lower = (text, lang) => String(text ?? '').toLocaleLowerCase(lang === 'tr' ? 'tr' : 'en')

export function substateText(card, mode = 'short', lang = DEFAULT_LANG) {
  if (!card) return t(lang, 'unclassified')
  if (card.substate) return substateLabel(card.substate, mode, lang)
  return lower(card.stage ? stageLabel(card.stage, lang) : '', lang)
}

// ── activity groups: each group has its own color (same ids as session_board_core/activity.GROUPS) ──
export const GROUP_COLOR = {
  read: '#7f8ea3', code: '#4f86f7', specs: '#7cb518', test: '#22a55a', docs: '#c9a400', git: '#a87a52',
  commit: '#f2762e', build: '#6f9a7a', run: '#14a3b8', web: '#c74fd0', image: '#5aa9e6',
  thinking: '#ec6fa0', plan: '#16a394', ask: '#d9b21c', agent: '#7068f0', memory: '#a46ee8', other: '#9a9ea6'
}
export const FAIL_COLOR = 'var(--ui-red)'
export const groupColor = name => (has(GROUP_COLOR, name) ? GROUP_COLOR[name] : GROUP_COLOR.other)

const tone = (varName, extra = {}) => ({ varName, color: `var(${varName})`, faint: false, attention: false, ...extra })

// Badge color: waiting > failure > group of the live activity (while the model works) > stage.
export function chipTone(card, settings = {}) {
  if (!card || !card.classified) return tone('--ui-text-quaternary', { faint: true })
  if (card.substate === 'awaiting-access') return tone('--ui-red', { attention: true })
  if (WAITING.includes(card.substate)) return tone('--ui-yellow', { attention: true })
  const base = tone(STAGE_VAR[card.stage] || '--ui-text-tertiary')
  if (activityText(card, 'short', settings)) {
    const a = card.activity
    if (a.kind === 'test' && a.result && a.result.ok === false) return { ...base, color: FAIL_COLOR }
    if (a.group) return { ...base, color: groupColor(a.group) }
  }
  return base
}

const unit = (lang, k) => t(lang, `unit.${k}`)

export function formatDuration(seconds, lang = DEFAULT_LANG) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0))
  if (s < 60) return t(lang, 'justNow')
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} ${unit(lang, 'min')}`
  const hrs = Math.floor(m / 60)
  if (hrs < 24) return m % 60 ? `${hrs} ${unit(lang, 'h')} ${m % 60} ${unit(lang, 'min')}` : `${hrs} ${unit(lang, 'h')}`
  return `${Math.floor(hrs / 24)} ${unit(lang, 'd')}`
}

// ── live activity, plan, turn ──────────────────────────────────────────────────────────────────
const PLAN_MARK = { completed: '●', in_progress: '◐', pending: '○', cancelled: '✕' }

export function activityLabel(a, mode = 'short', lang = DEFAULT_LANG) {
  if (!a) return ''
  let text = verbLabel(a.verb || '', lang)
  if (mode === 'long' && a.target && a.target !== (a.verb || '')) {
    const target = a.kind === 'board' ? boardTarget(a.target, lang)
      : a.kind === 'review' ? lastToolLabel(legacyText(a.target), lang) : a.target
    text = `${text}: ${target}`
  }
  if (a.kind === 'test' && a.result) {
    const mark = a.result.ok ? '✓' : '✗'
    text += a.result.total != null ? ` ${a.result.passed}/${a.result.total} ${mark}` : ` ${mark}`
  }
  return text
}

export function planSymbols(plan) {
  return (plan || []).map(s => PLAN_MARK[s.status] || '○').join('')
}

export function planProgress(plan) {
  const items = (plan || []).filter(s => s.status !== 'cancelled')
  const current = items.find(s => s.status === 'in_progress') || items.find(s => s.status === 'pending')
  return { done: items.filter(s => s.status === 'completed').length, total: items.length, current: current?.content || '' }
}

export function activityText(card, mode = 'short', settings = {}, lang = DEFAULT_LANG) {
  if (settings?.badge_activity === false) return null
  const a = card?.activity
  if (!a?.active || WAITING.includes(card.substate)) return null  // the model is working; only waits take precedence
  const text = activityLabel(a, mode, lang)
  const p = planProgress(card.plan)
  return p.total ? `${text} · ${p.done}/${p.total}` : text
}

// Badge text: live activity (with its counter) or substate + plan counter ("review · 2/4").
export function badgeText(card, mode = 'short', settings = {}, lang = DEFAULT_LANG) {
  const live = activityText(card, mode, settings, lang)
  if (live) return live
  if (card && !card.classified) return t(lang, 'unclassified')
  const base = substateText(card, mode, lang)
  const p = planProgress(card?.plan)
  return p.total ? `${base} · ${p.done}/${p.total}` : base
}

const ago = (s, lang) => (s < 60 ? t(lang, 'justNow') : t(lang, 'ago', { d: formatDuration(s, lang) }))

export function turnSummary(card, now, lang = DEFAULT_LANG) {
  const turn = card?.turn
  if (!turn || !turn.tool_count) return null
  const parts = []
  const files = turn.file_count ?? turn.files?.length ?? 0
  if (files) parts.push(t(lang, 'files', { n: files }))
  if (turn.last_test) {
    const mark = turn.last_test.ok ? '✓' : '✗'
    const word = t(lang, 'test')
    parts.push(turn.last_test.total != null ? `${word} ${turn.last_test.passed}/${turn.last_test.total} ${mark}` : `${word} ${mark}`)
  }
  parts.push(t(lang, 'tools', { n: turn.tool_count }))
  if (turn.started_at) parts.push(formatDuration((turn.ended_at || now) - turn.started_at, lang))
  return t(lang, 'turnSummary', { parts: parts.join(' · ') })
}

function clock(at) {
  if (!at) return ''
  const d = new Date(at * 1000)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

// ── subagents ──────────────────────────────────────────────────────────────────────────────────
export const SUBAGENT_ICON = { running: '⟳', completed: '✓', failed: '✗', interrupted: '‖', unknown: '?' }
export const SUBAGENT_VISIBLE = 5

export function subagentCounts(list = []) {
  const by = s => list.filter(x => x.status === s).length
  return { total: list.length, done: by('completed'), running: by('running'), failed: by('failed') }
}

function spanText(seconds, lang) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0))
  return s < 60 ? `${s} ${unit(lang, 's')}` : formatDuration(s, lang)
}

// A subagent's last tool is stored as act.label(..., 'long'): "<verb>" or "<verb>: <target>"; only the verb is
// translated, the target (file name / command) is user data.
function lastToolLabel(text, lang) {
  const s = String(text)
  if (has(TR_VERB, s) || /^tool: /.test(s)) return verbLabel(s, lang)
  const i = s.indexOf(': ')
  if (i > 0 && has(TR_VERB, s.slice(0, i))) return `${verbLabel(s.slice(0, i), lang)}: ${s.slice(i + 2)}`
  return s
}

export function subagentLine(row, now, lang = DEFAULT_LANG) {
  const icon = SUBAGENT_ICON[row.status] || SUBAGENT_ICON.unknown
  let tail = ''
  if (row.status === 'running') {
    tail = row.last_tool ? lastToolLabel(row.last_tool, lang) : (row.started_at ? spanText(now - row.started_at, lang) : '')
  } else if (row.duration_ms != null) {
    tail = spanText(row.duration_ms / 1000, lang)
  } else if (row.started_at && row.ended_at) {
    tail = spanText(row.ended_at - row.started_at, lang)
  }
  return `${icon} ${row.goal || row.child_session_id}${tail ? ` · ${tail}` : ''}`
}

export function subagentTooltip(row, lang = DEFAULT_LANG) {
  return [
    row.goal || row.child_session_id,
    t(lang, 'subStatus', { status: pick(lang, 'subagent', row.status) }) +
      (row.role ? ` · ${t(lang, 'subRole', { role: row.role })}` : '') +
      (row.tool_count ? ` · ${t(lang, 'tools', { n: row.tool_count })}` : ''),
    row.summary ? t(lang, 'subSummary', { summary: row.summary }) : null
  ].filter(Boolean).join('\n')
}

function subagentsOf(data, ids) {
  const out = []
  const seen = new Set()
  for (const id of ids) {
    for (const row of data?.subagents?.[id] || []) {
      if (!seen.has(row.child_session_id)) {
        seen.add(row.child_session_id)
        out.push(row)
      }
    }
  }
  return out.sort((a, b) => (a.started_at || 0) - (b.started_at || 0))
}

// Server error → reason text (the 409/422 `detail`); translate it for display with backendText().
export function extractError(error, lang = DEFAULT_LANG) {
  const text = String(error?.message ?? error ?? '')
  const json = text.match(/\{[\s\S]*\}/)
  if (json) {
    try {
      const parsed = JSON.parse(json[0])
      if (parsed && typeof parsed.detail === 'string') return parsed.detail
    } catch {
      /* fall back to plain text */
    }
  }
  return text.replace(/^Error(?: invoking remote method[^:]*:)?\s*(?:Error:\s*)?/, '').trim() || t(lang, 'unknownError')
}

export function rootOf(row) {
  return row._lineage_root_id || row.id || row.session_id
}

// Every id a row may carry: durable root, stored id, live session_id, resolved tip.
export function idsOf(row) {
  return new Set([row._lineage_root_id, row.id, row.session_id, row.resolved_id].filter(Boolean))
}

const LIST_LIMIT = 200 // gateway session.list bound: 1..200

// Shared (canonical) gateway: scope 'stored' returns saved chats, the default 'live' the open ones.
// An older gateway rejects the 'scope' key; then the unscoped call is the only source.
export async function listSessions() {
  const results = await Promise.allSettled([
    host.request('session.list', { scope: 'stored', limit: LIST_LIMIT }),
    host.request('session.list', { limit: LIST_LIMIT })
  ])
  const ok = results.filter(r => r.status === 'fulfilled')
  if (!ok.length) throw results[0].reason
  const merged = []
  for (const { value } of ok) {
    for (const row of Array.isArray(value?.sessions) ? value.sessions : []) {
      const ids = idsOf(row)
      const existing = merged.find(m => [...idsOf(m)].some(id => ids.has(id)))
      if (!existing) {
        merged.push({ ...row })
        continue
      }
      for (const key of ['session_id', 'resolved_id', 'model', 'title']) {
        if (!existing[key] && row[key]) existing[key] = row[key]
      }
      if (row.running) existing.running = true
    }
  }
  return merged
}

export function buildItems(data, { showArchived = false } = {}) {
  if (!data) return []
  const cards = data.cards || {}
  const meta = data.meta || {}
  const items = (data.rows || []).map(row => {
    const root = rootOf(row)
    const ids = [root, ...idsOf(row)]
    const found = ids.find(id => cards[id])
    const metaId = ids.find(id => meta[id])
    return {
      id: root,
      openId: row.id || row.session_id,
      title: row.title || (metaId && meta[metaId].title) || row.preview || root,
      card: found ? cards[found] : null,
      meta: metaId ? meta[metaId] : {},
      subagents: subagentsOf(data, ids),
      archived: false
    }
  })
  if (showArchived) {
    const seen = new Set(items.map(i => i.id))
    for (const a of data.archived || []) {
      if (!seen.has(a.id)) {
        items.push({ id: a.id, openId: a.id, title: a.title || a.id, card: cards[a.id] || null, meta: a,
          subagents: subagentsOf(data, [a.id]), archived: true })
      }
    }
  }
  return items
}

const norm = s => String(s ?? '').toLocaleLowerCase('tr')

export function filterItems(items, f = {}) {
  const q = norm(f.text).trim()
  return items.filter(item => {
    const c = item.card
    if (f.hideUnclassified && !c?.classified) return false
    if (f.waitingOnMe && !(c && WAITING_ON_ME.includes(c.substate))) return false
    if (f.substates?.length && !(c && f.substates.includes(c.substate))) return false
    for (const key of Object.keys(LABELS)) {
      const wanted = f.labels?.[key]
      if (wanted?.length && !(c && wanted.includes(c[key]))) return false
    }
    if (q) {
      const labels = Object.keys(LABELS).map(k => c?.[k]).filter(Boolean)
      const hay = norm([item.title, c?.model_tool, c?.acceptance_criteria, c?.note, item.meta?.project,
        ...labels, ...labels.flatMap(v => ['tr', 'en'].map(l => valueLabel(v, l)))].filter(Boolean).join(' '))
      if (!hay.includes(q)) return false
    }
    return true
  })
}

export function laneKey(item, groupBy) {
  if (groupBy === 'project') return item.meta?.project || ''
  if (LABELS[groupBy]) return item.card?.[groupBy] || ''
  return '*'
}

export function groupItems(items, groupBy, lang = DEFAULT_LANG) {
  if (!groupBy || groupBy === 'none') return [{ key: '*', title: '', items }]
  const map = new Map()
  for (const item of items) {
    const key = laneKey(item, groupBy)
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(item)
  }
  const order = LABELS[groupBy]?.values || [...map.keys()].filter(Boolean).sort((a, b) => a.localeCompare(b, 'tr'))
  const keys = [...order.filter(k => map.has(k)), ...[...map.keys()].filter(k => !order.includes(k) && k), ...(map.has('') ? [''] : [])]
  return keys.map(key => ({
    key,
    title: key ? (groupBy === 'project' ? key : valueLabel(key, lang)) : t(lang, groupBy === 'project' ? 'noProject' : 'noLabel'),
    items: map.get(key)
  }))
}

export function stageOf(item) {
  return item.card?.stage || DEFAULT_STAGE
}

export function wipState(items, limit) {
  const n = items.filter(i => stageOf(i) === REVIEW).length
  return { n, limit, over: n > limit }
}

const clipText = (text, n) => (String(text).length > n ? `${String(text).slice(0, n - 1).trimEnd()}…` : String(text))

export function tooltipLines(card, mode, lang = DEFAULT_LANG) {
  if (!card) return [t(lang, 'unclassifiedSession'), t(lang, 'menuHint')]
  const lines = [
    t(lang, 'tipStage', { stage: `${stageLabel(card.stage, lang)}${card.substate ? ` · ${substateText(card, 'long', lang)}` : ''}` }),
    t(lang, 'tipLabels', { labels: Object.keys(LABELS).map(k => card[k] ? valueLabel(card[k], lang) : '—').join(' / ') }),
    t(lang, 'tipRounds', { n: card.rounds ?? 0, d: formatDuration(card.time_in_state, lang) })
  ]
  if (!card.classified) lines.unshift(t(lang, 'unclassifiedTitle'))
  if (card.purpose) lines.unshift(t(lang, 'tipPurpose', { purpose: card.purpose }))
  if (card.stale) lines.push(t(lang, 'stale'))
  if (card.needs_rewrite) lines.push(`⚠ ${backendText(card.note || REWRITE_NOTE, lang)}`)
  else if (card.note) lines.push(t(lang, 'tipNote', { note: backendText(card.note, lang) }))
  if (card.manual_override) lines.push(t(lang, 'tipManual'))
  if (card.activity) lines.push(t(lang, card.activity.active ? 'tipNow' : 'tipLast', { text: activityLabel(card.activity, 'long', lang) }))
  if (card.plan?.length) {  // no step list in the tooltip: one counter line + the current step
    const p = planProgress(card.plan)
    lines.push(p.done === p.total
      ? t(lang, 'planDone', { done: p.done, total: p.total })
      : `${t(lang, 'plan', { done: p.done, total: p.total })}${p.current ? ` · ${clipText(p.current, 60)}` : ''}`)
  }
  void mode
  return lines
}

// ── tiny JSX helper ────────────────────────────────────────────────────────────────────────────
function h(type, props, ...children) {
  const { key, ...rest } = props || {}
  const kids = children.flat().filter(c => c !== null && c !== undefined && c !== false)
  if (kids.length === 0) return jsx(type, rest, key)
  if (kids.length === 1) return jsx(type, { ...rest, children: kids[0] }, key)
  return jsxs(type, { ...rest, children: kids }, key)
}

const tint = (v, pct) => `color-mix(in srgb, var(${v}) ${pct}%, transparent)`
const tintC = (color, pct) => `color-mix(in srgb, ${color} ${pct}%, transparent)`
const stop = e => e.stopPropagation()

// ── language hooks ─────────────────────────────────────────────────────────────────────────────
const LangContext = createContext(null)

// App locale (fallback for an old backend without `system_language`): the host's useI18n() (older hosts lack
// it) → navigator.language.
function useAppLocale() {
  const i18n = typeof sdk.useI18n === 'function' ? sdk.useI18n() : null
  return i18n?.locale || globalThis.navigator?.language || ''
}

// Outside React (palette label): the document language → navigator.language.
const appLocaleNow = () => globalThis.document?.documentElement?.lang || globalThis.navigator?.language || ''

// settings.language ('auto' | 'tr' | 'en', default 'auto') + the backend's system_language + the app locale.
export function useLang(settings, systemLang) {
  const app = useAppLocale()
  return resolveLang(settings?.language, systemLang, app)
}

// Inside a page the provider decides; a component rendered on its own follows the app locale.
function useActiveLang(explicit) {
  const provided = useContext(LangContext)
  const app = useAppLocale()
  return explicit || provided || resolveLang('auto', undefined, app)
}

const withLang = (lang, child) => h(LangContext.Provider, { value: lang }, child)

// The palette label is a registration-time string: register() sets this to re-register it whenever the
// language inputs (setting, system language) become known or change.
let syncPalette = () => {}
function usePaletteSync(settings, systemLang) {
  const pref = settings?.language
  useEffect(() => { if (settings) syncPalette(pref, systemLang) }, [!!settings, pref, systemLang])
}

// ── data ───────────────────────────────────────────────────────────────────────────────────────
let CTX = null

async function fetchBoard(showArchived) {
  const rows = await listSessions()
  const ids = new Set()
  for (const r of rows) for (const id of idsOf(r)) ids.add(id)
  const data = await CTX.rest('/board', { method: 'POST', body: { ids: [...ids], include_archived: !!showArchived } })
  noteBackend(data)
  const idsByRoot = {}
  for (const r of rows) idsByRoot[rootOf(r)] = [...idsOf(r)]
  return { ...data, rows, idsByRoot }
}

function useBoard(showArchived = false) {
  return sdk.useQuery({
    queryKey: [...QK, 'board', !!showArchived],
    queryFn: () => fetchBoard(showArchived),
    select: normalizeBoard,  // old backend: Turkish identifiers → English
    refetchInterval: 5000,
    staleTime: 2000
  })
}

function invalidate() {
  sdk.queryClient.invalidateQueries({ queryKey: QK })
}

async function post(path, body) {
  const res = await CTX.rest(path, { method: 'POST', body: toBackendBody(body) })
  invalidate()
  return res
}

const enc = encodeURIComponent

// Card change from the badge menu or a drag (English ids; an old backend gets the Turkish ones).
export const sendCardChange = (sessionId, path, body) => post(`/cards/${enc(sessionId)}${path}`, body)

// ── badge ──────────────────────────────────────────────────────────────────────────────────────
function Chip({ card, mode, compact = false, settings }) {
  const lang = useActiveLang()
  const tone = chipTone(card, settings)
  const waiting = tone.attention
  const text = badgeText(card, mode, settings, lang)
  const wide = text.length > 10
  return h('span', {
    style: {
      display: 'inline-flex', alignItems: 'center', gap: 3, maxWidth: compact ? (wide ? 150 : 96) : 220,
      padding: '0 6px', height: 16, borderRadius: 8, fontSize: 10.5, lineHeight: '16px',
      fontWeight: waiting ? 600 : 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
      // a group color (hex) is mixed with the theme text color so yellow/grey stay readable on light backgrounds
      color: tone.color.startsWith('#') ? `color-mix(in srgb, ${tone.color} 78%, var(--ui-text-primary))` : tone.color,
      background: tone.faint ? 'transparent' : tintC(tone.color, waiting ? 26 : 14),
      border: `1px ${tone.faint ? 'dashed' : 'solid'} ${tintC(tone.color, tone.faint ? 60 : 45)}`,
      opacity: tone.faint ? 0.7 : 1
    }
  },
  waiting ? h('span', { 'aria-hidden': true }, '●') : null,
  card?.stale ? h('span', { 'aria-hidden': true }, '⚠') : null,
  h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' } },
    text))
}

function OptionButton({ active, onClick, children, tone }) {
  const v = tone || '--ui-accent'
  return h('button', {
    type: 'button',
    onClick,
    style: {
      fontSize: 11, padding: '2px 7px', borderRadius: 6, cursor: 'pointer',
      color: active ? `var(${v})` : 'var(--ui-text-secondary)',
      background: active ? tint(v, 16) : 'transparent',
      border: `1px solid ${active ? tint(v, 55) : 'var(--ui-stroke-secondary)'}`
    }
  }, children)
}

function Section({ title, children }) {
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
    h('div', { style: { fontSize: 10.5, textTransform: 'uppercase', letterSpacing: 0.4, color: 'var(--ui-text-tertiary)' } }, title),
    h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 4 } }, children))
}

// Badge menu entries: the request each one sends (English identifiers) and its label.
export function menuOptions(lang = DEFAULT_LANG) {
  return {
    stages: STAGES.map(s => ({ id: s, label: stageLabel(s, lang), path: '/stage', body: { stage: s } })),
    substates: SUBSTATES.map(s => ({ id: s, label: substateLabel(s, 'long', lang), path: '/substate', body: { substate: s } }))
  }
}

// Badge menu: stage + substate only. Labels (delegation/risk/verification/work type) stay in the data and
// the rules; the agent writes them with session_classify and the menu does not show them.
export function CardMenu({ sessionId, card, lang: langProp }) {
  const lang = useActiveLang(langProp)
  const [error, setError] = useState('')
  const options = menuOptions(lang)
  const run = async (path, body) => {
    setError('')
    try {
      await sendCardChange(sessionId, path, body)
    } catch (e) {
      setError(backendText(extractError(e, lang), lang))
    }
  }
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10, width: 300, padding: 2 } },
    h('div', { style: { fontSize: 12, color: 'var(--ui-text-secondary)' } },
      card ? t(lang, 'menuHeader', { stage: stageLabel(card.stage, lang), n: card.rounds ?? 0 }) : t(lang, 'unclassifiedSession')),
    h(Section, { title: t(lang, 'sectionStage') }, options.stages.map(o => h(OptionButton, {
      key: o.id, active: card?.stage === o.id, tone: STAGE_VAR[o.id], onClick: () => run(o.path, o.body)
    }, o.label))),
    h(Section, { title: t(lang, 'sectionSubstate') }, options.substates.map(o => h(OptionButton, {
      key: o.id, active: card?.substate === o.id, tone: chipTone({ classified: true, substate: o.id, stage: 'with-ai' }).varName,
      onClick: () => run(o.path, o.body)
    }, o.label))),
    error ? h('div', { role: 'alert', style: { fontSize: 11.5, color: 'var(--ui-red)' } }, error) : null)
}

// ── badge tooltip: header lines + recent actions ───────────────────────────────────────────────
export function formatMs(ms, lang = DEFAULT_LANG) {
  if (ms == null || !Number.isFinite(Number(ms))) return ''
  const s = Number(ms) / 1000
  if (s < 10) return `${s.toFixed(1).replace('.', t(lang, 'decimal'))} ${unit(lang, 's')}`
  if (s < 60) return `${Math.round(s)} ${unit(lang, 's')}`
  const m = Math.floor(s / 60)
  const rest = Math.round(s - m * 60)
  if (m < 60) return rest ? `${m} ${unit(lang, 'min')} ${rest} ${unit(lang, 's')}` : `${m} ${unit(lang, 'min')}`
  return formatDuration(s, lang)
}

const delta = (a, r) => (a || r ? [a ? `+${a}` : '', r ? `−${r}` : ''].filter(Boolean).join(' ') : '')
const mark = ok => (ok === true ? '✓' : ok === false ? '✗' : '')

export function itemExtra(item, lang = DEFAULT_LANG) {
  const r = item.result
  return [
    delta(item.added, item.removed),
    r && r.total != null ? `${r.passed}/${r.total}` : '',
    formatMs(item.ms, lang),
    mark(item.ok)
  ].filter(Boolean).join(' · ')
}

export function groupStat(g, lang = DEFAULT_LANG) {
  if (g.group === 'thinking') return formatMs(g.ms, lang)
  return [delta(g.added, g.removed), g.failed ? `✗${g.failed}` : ''].filter(Boolean).join(' · ')
}

export function testPill(run, lang = DEFAULT_LANG) {
  const color = run.ok === false ? FAIL_COLOR : GROUP_COLOR.test
  const word = t(lang, 'test')
  if (run.ok == null && run.ms == null && run.total == null) return { text: `${word} · …`, color }
  return { text: run.total != null ? `${word} · ${run.passed}/${run.total}` : `${word} · ${mark(run.ok) || '✓'}`, color }
}

export function agentPill(list, lang = DEFAULT_LANG) {
  if (!list?.length) return null
  const c = subagentCounts(list)
  let text = `${t(lang, 'agentPill')} · ${c.done}/${c.total}`
  if (c.running) text += ` ⟳${c.running}`
  if (c.failed) text += ` ✗${c.failed}`
  return { text, color: c.failed ? FAIL_COLOR : GROUP_COLOR.agent }
}

// The tooltip background may be light or dark: text color mixes the group tone with the current text color.
function Pill({ color, children, dot = true }) {
  return h('span', {
    style: {
      display: 'inline-flex', alignItems: 'center', gap: 3, height: 17, lineHeight: '17px', padding: '0 6px',
      borderRadius: 9, fontSize: 10.5, fontWeight: 600, whiteSpace: 'nowrap',
      color: `color-mix(in srgb, ${color} 72%, currentColor)`, background: tintC(color, 20), border: `1px solid ${tintC(color, 55)}`
    }
  }, dot ? h('span', { 'aria-hidden': true }, '●') : null, children)
}

const markColor = text => (text.endsWith('✗') ? FAIL_COLOR : text.endsWith('✓') ? 'var(--ui-green)' : undefined)

const textStyle = group => (group === 'thinking'  // do not cut thinking summaries: at most 2 lines
  ? { overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }
  : { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' })

// Timeline row: time · group name (in the group's color) · what was done · extra info.
function TimelineRow({ it, lang }) {
  const extra = itemExtra(it, lang)
  const color = groupColor(it.group)
  const text = itemText(it.text, lang)
  return h('div', {
    style: { display: 'grid', gridTemplateColumns: '38px 58px minmax(0, 1fr) auto', gap: 6, fontSize: 11.5 }
  },
  h('span', { style: { opacity: 0.72, fontVariantNumeric: 'tabular-nums' } }, clock(it.at)),
  h('span', {
    style: { fontSize: 10.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
      color: `color-mix(in srgb, ${color} 72%, currentColor)` }
  }, groupLabel(it.group, lang)),
  h('span', { title: text, style: textStyle(it.group) }, text),
  h('span', { style: { fontSize: 11, fontVariantNumeric: 'tabular-nums', color: markColor(extra), opacity: markColor(extra) ? 1 : 0.72 } }, extra))
}

function ActivityGroups({ groups, subagents, lang }) {
  if (!groups?.total && !subagents?.length) return null
  const tests = (groups?.tests || []).map(run => testPill(run, lang))
  const agent = agentPill(subagents, lang)
  const sum = [t(lang, 'actions', { n: groups?.total || 0 }), groups?.span ? formatMs(groups.span * 1000, lang) : '', groups?.failed ? `✗${groups.failed}` : '']
    .filter(Boolean).join(' · ')
  const muted = { opacity: 0.72 }
  const timeline = groups?.timeline
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3, marginTop: 4, paddingTop: 5, borderTop: '1px solid color-mix(in srgb, currentColor 18%, transparent)', minWidth: 300, maxWidth: 440 } },
    h('div', { style: muted }, t(lang, 'recentActions', { summary: sum })),
    tests.length || agent ? h('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap', margin: '1px 0' } },
      ...tests.map((pill, i) => h(Pill, { key: `t${i}`, color: pill.color }, pill.text)),
      groups?.tests_more ? h('span', { key: 'tm', style: muted }, `+${groups.tests_more}`) : null,
      agent ? h(Pill, { key: 'a', color: agent.color }, agent.text) : null) : null,
    // newer server: one list ordered by time (newest first); the grouped view stays for older server responses
    ...(Array.isArray(timeline) ? [
      ...timeline.map((it, i) => h(TimelineRow, { key: i, it, lang })),
      groups.total > timeline.length ? h('div', { key: 'more', style: { fontSize: 11, ...muted } }, t(lang, 'olderActions', { n: groups.total - timeline.length })) : null
    ] : (groups?.groups || []).map(g => h('div', { key: g.group, style: { display: 'flex', flexDirection: 'column', gap: 1, marginTop: 3 } },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
        h(Pill, { color: groupColor(g.group), dot: false }, `${groupLabel(g.group, lang)} ${g.count}`),
        groupStat(g, lang) ? h('span', { style: { fontSize: 11, ...muted } }, groupStat(g, lang)) : null),
      ...g.items.map((it, i) => {
        const extra = itemExtra(it, lang)
        const text = itemText(it.text, lang)
        return h('div', {
          key: i, style: { display: 'grid', gridTemplateColumns: '38px minmax(0, 1fr) auto', gap: 6, paddingLeft: 8, fontSize: 11.5 }
        },
        h('span', { style: { ...muted, fontVariantNumeric: 'tabular-nums' } }, clock(it.at)),
        h('span', { title: text, style: textStyle(g.group) }, text),
        h('span', { style: { fontSize: 11, fontVariantNumeric: 'tabular-nums', color: markColor(extra), opacity: markColor(extra) ? 1 : 0.72 } }, extra))
      }),
      g.count > g.items.length ? h('div', { style: { paddingLeft: 8, fontSize: 11, ...muted } }, t(lang, 'more', { n: g.count - g.items.length })) : null))),
    !Array.isArray(timeline) && groups?.hidden?.length ? h('div', { style: { fontSize: 11, marginTop: 3, ...muted } },
      t(lang, 'moreGroups', { n: groups.hidden.length, list: groups.hidden.map(x => `${groupLabel(x.group, lang)} ${x.count}`).join(' · ') })) : null)
}

export function TipBody({ card, subagents = [], mode, lang: langProp }) {
  const lang = useActiveLang(langProp)
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11.5 } },
    ...tooltipLines(card, mode, lang).map((l, i) => h('div', { key: i }, l)),
    card ? h(ActivityGroups, { groups: card.groups, subagents, lang }) : null)
}

// Badge panel: hovering shows the "tooltip" (history, scrollable), clicking opens the menu. Moving the
// pointer from the badge into the panel keeps it open; leaving both closes it after a short delay.
export const HOVER_OPEN_MS = 250
export const HOVER_CLOSE_MS = 220
export function nextBadgeMode(mode, event) {
  if (event === 'click') return mode === 'menu' ? null : 'menu'
  if (event === 'dismiss') return null
  if (mode === 'menu') return mode  // hover does not change an open menu
  if (event === 'hover') return 'hover'
  if (event === 'leave') return null
  return mode
}

export const TIP_MAX_HEIGHT = 460

function Badge({ sessionId, card, mode, compact, settings, subagents = [] }) {
  const lang = useActiveLang()
  const [panel, setPanel] = useState(null)  // null | 'hover' | 'menu'
  const timer = useRef(null)
  const { Popover, PopoverTrigger, PopoverContent } = sdk
  const clear = () => { if (timer.current) { clearTimeout(timer.current); timer.current = null } }
  const later = (event, ms) => { clear(); timer.current = setTimeout(() => setPanel(m => nextBadgeMode(m, event)), ms) }
  useEffect(() => clear, [])
  const hoverIn = () => { if (panel === 'hover') clear(); else if (panel !== 'menu') later('hover', HOVER_OPEN_MS) }
  const hoverOut = () => { if (panel === 'menu') return; later('leave', HOVER_CLOSE_MS) }
  const trigger = h('button', {
    type: 'button',
    'aria-label': `session-board: ${card && !card.classified ? t(lang, 'unclassified') : substateText(card, 'long', lang)}`,
    style: { background: 'none', border: 0, padding: 0, cursor: 'pointer', display: 'inline-flex' },
    onClick: e => { e.stopPropagation(); e.preventDefault(); clear(); setPanel(m => nextBadgeMode(m, 'click')) },
    onPointerEnter: hoverIn, onPointerLeave: hoverOut,
    onPointerDown: stop, onMouseDown: stop, onDoubleClick: stop
  }, h(Chip, { card, mode, compact, settings }))
  if (!Popover) return trigger
  const hover = panel === 'hover'
  const body = hover
    ? h('div', {
      'data-sb-tip': '',
      style: { maxHeight: TIP_MAX_HEIGHT, overflowY: 'auto', overscrollBehavior: 'contain', paddingRight: 4 }
    }, h(TipBody, { card, subagents, mode, lang }))
    : h(CardMenu, { sessionId, card, lang })
  return h('span', { onClick: stop, onPointerDown: stop, style: { display: 'inline-flex' } },
    h(Popover, { open: panel !== null, onOpenChange: o => { if (!o) { clear(); setPanel(null) } } },
      h(PopoverTrigger, { asChild: true }, h('span', { style: { display: 'inline-flex' } }, trigger)),
      h(PopoverContent, {
        align: 'start', side: 'right', onClick: stop,
        onPointerEnter: hover ? clear : undefined, onPointerLeave: hover ? hoverOut : undefined,
        // the hover panel must not steal focus from the chat composer
        onOpenAutoFocus: hover ? e => e.preventDefault() : undefined,
        onCloseAutoFocus: e => e.preventDefault(),
        style: hover ? { width: 'auto', minWidth: 300, maxWidth: 460, fontSize: 11.5 } : undefined
      }, body)))
}

function RowBadge({ sessionId }) {
  const q = useBoard(false)
  const procs = useAllProcesses()
  const lang = useLang(q.data?.settings, q.data?.system_language)
  usePaletteSync(q.data?.settings, q.data?.system_language)
  if (!q.data) return null
  const cards = q.data.cards || {}
  const ids = [sessionId, ...(q.data.idsByRoot?.[sessionId] || [])]
  const hit = ids.find(id => cards[id])
  const card = hit ? cards[hit] : null
  const subagents = subagentsOf(q.data, ids)
  const badge = h(Badge, { sessionId, card, mode: q.data.settings?.badge_text || 'short', compact: true, settings: q.data.settings, subagents })
  const running = subagentCounts(subagents).running
  const procCount = runningProcCount(procs.data, ids)
  if (!running && !procCount) return withLang(lang, badge)
  const label = t(lang, 'subagentsRunning', { n: running })
  const procLabel = procsBadgeText(procCount, lang)
  return withLang(lang, h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 3 } }, badge,
    running ? h('span', {
      title: label, 'aria-label': label,
      style: { fontSize: 10.5, color: 'var(--ui-accent)', fontWeight: 600 }
    }, `⟳${running}`) : null,
    procCount ? h('span', {
      'data-sb-procs': String(procCount), title: procLabel, 'aria-label': procLabel,
      style: {
        fontSize: 10.5, lineHeight: '14px', padding: '0 5px', borderRadius: 7, fontWeight: 600, color: 'var(--ui-green)',
        background: 'color-mix(in srgb, var(--ui-green) 16%, transparent)'
      }
    }, String(procCount)) : null))
}

// Row head: the card's 1–2 word topic as a muted tag; hover shows why the chat was opened.
function RowTopic({ sessionId }) {
  const q = useBoard(false)
  const lang = useLang(q.data?.settings, q.data?.system_language)
  if (!q.data) return null
  const cards = q.data.cards || {}
  const ids = [sessionId, ...(q.data.idsByRoot?.[sessionId] || [])]
  const card = cards[ids.find(id => cards[id])]
  if (!card?.topic) return null
  const tip = card.purpose ? t(lang, 'tipPurpose', { purpose: card.purpose }) : card.topic
  return h('span', {
    'data-sb-topic': card.topic, title: tip, 'aria-label': tip,
    style: {
      flex: 'none', alignSelf: 'center', whiteSpace: 'nowrap',
      fontSize: 10.5, lineHeight: '15px', fontWeight: 600, padding: '0 5px', borderRadius: 4, marginRight: 2,
      color: 'var(--ui-text-secondary, var(--muted-foreground))',
      background: 'color-mix(in srgb, var(--ui-text-secondary, currentColor) 14%, transparent)'
    }
  }, card.topic)
}

// ── Kanban page ────────────────────────────────────────────────────────────────────────────────
function usePersisted(key, initial) {
  const [value, setValue] = useState(() => CTX?.storage?.get(key, initial) ?? initial)
  const set = v => {
    setValue(v)
    CTX?.storage?.set(key, v)
  }
  return [value, set]
}

function ToggleButton({ active, onClick, children, title }) {
  return h('button', {
    type: 'button', onClick, title, 'aria-pressed': !!active,
    style: {
      fontSize: 12, padding: '3px 9px', borderRadius: 6, cursor: 'pointer', whiteSpace: 'nowrap',
      color: active ? 'var(--ui-accent)' : 'var(--ui-text-secondary)',
      background: active ? tint('--ui-accent', 14) : 'transparent',
      border: `1px solid ${active ? tint('--ui-accent', 50) : 'var(--ui-stroke-secondary)'}`
    }
  }, children)
}

export function FilterPanel({ filters, setFilters, lang: langProp }) {
  const lang = useActiveLang(langProp)
  const toggle = (list, v) => (list.includes(v) ? list.filter(x => x !== v) : [...list, v])
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10, width: 320 } },
    h(Section, { title: t(lang, 'sectionSubstate') }, SUBSTATES.map(s => h(OptionButton, {
      key: s, active: filters.substates.includes(s),
      onClick: () => setFilters({ ...filters, substates: toggle(filters.substates, s) })
    }, substateLabel(s, 'long', lang)))),
    ...Object.entries(LABELS).map(([key, def]) => h(Section, { key, title: labelTitle(key, lang) }, def.values.map(v => h(OptionButton, {
      key: v, active: (filters.labels[key] || []).includes(v),
      onClick: () => setFilters({ ...filters, labels: { ...filters.labels, [key]: toggle(filters.labels[key] || [], v) } })
    }, valueLabel(v, lang))))),
    h('div', null, h(OptionButton, { onClick: () => setFilters(EMPTY_FILTERS) }, t(lang, 'clearFilters'))))
}

const EMPTY_FILTERS = { substates: [], labels: {} }

function SubagentList({ list, now }) {
  const lang = useActiveLang()
  const [open, setOpen] = useState(false)
  if (!list?.length) return null
  const counts = subagentCounts(list)
  const shown = open ? list : list.slice(0, SUBAGENT_VISIBLE)
  const hidden = list.length - shown.length
  const tone = { running: 'var(--ui-accent)', failed: 'var(--ui-red)', interrupted: 'var(--ui-orange)' }
  return h('div', {
    style: { display: 'flex', flexDirection: 'column', gap: 2, borderTop: '1px solid var(--ui-stroke-secondary)', paddingTop: 4 }
  },
  h('div', { style: { fontSize: 10.5, color: 'var(--ui-text-secondary)', fontWeight: 500 } },
    t(lang, 'subagents', { done: counts.done, total: counts.total }),
    counts.running ? h('span', { style: { color: tone.running } }, ` · ⟳${counts.running}`) : null,
    counts.failed ? h('span', { style: { color: tone.failed } }, ` · ✗${counts.failed}`) : null),
  ...shown.map(row => h('div', {
    key: row.child_session_id, title: subagentTooltip(row, lang),
    style: {
      fontSize: 10.5, paddingLeft: Math.max(0, (row.depth || 1) - 1) * 10, color: tone[row.status] || 'var(--ui-text-tertiary)',
      whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'
    }
  }, subagentLine(row, now, lang))),
  hidden > 0 || open ? h('button', {
    type: 'button', onClick: e => { e.stopPropagation(); setOpen(o => !o) },
    style: { alignSelf: 'flex-start', background: 'none', border: 0, padding: 0, fontSize: 10.5, color: 'var(--ui-accent)', cursor: 'pointer' }
  }, open ? t(lang, 'showLess') : t(lang, 'more', { n: hidden })) : null)
}

function ActivityLines({ card, now }) {
  const lang = useActiveLang()
  if (!card) return null
  const line = { fontSize: 10.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }
  const a = card.activity
  const p = planProgress(card.plan)
  const summary = turnSummary(card, now, lang)
  return h(Fragment, null,
    a ? h('div', { style: { ...line, color: a.active ? 'var(--ui-text-primary)' : 'var(--ui-text-tertiary)' } },
      a.active ? activityLabel(a, 'long', lang) : t(lang, 'lastActivity', { text: activityLabel(a, 'long', lang), ago: ago(now - (a.at || now), lang) })) : null,
    p.total ? h('div', { style: { ...line, color: 'var(--ui-text-secondary)' } },
      h('span', { style: { letterSpacing: 1 } }, `Plan ${planSymbols(card.plan)}`),
      p.done === p.total ? `  ${t(lang, 'planDoneShort', { done: p.done, total: p.total })}` : `  ${p.done}/${p.total} · ${p.current}`) : null,
    summary ? h('div', { style: { ...line, color: 'var(--ui-text-tertiary)' } }, summary) : null)
}

function KanbanCard({ item, mode, rejected, onDragStart, now, settings }) {
  const lang = useActiveLang()
  const c = item.card
  const labelBadges = c ? Object.keys(LABELS).filter(k => c[k]).map(k => h('span', {
    key: k, title: labelTitle(k, lang),
    style: {
      fontSize: 10, padding: '0 5px', borderRadius: 4, color: k === 'risk' && c[k] === 'high' ? 'var(--ui-red)' : 'var(--ui-text-secondary)',
      border: '1px solid var(--ui-stroke-secondary)'
    }
  }, valueLabel(c[k], lang))) : []
  return h('div', {
    draggable: true,
    onDragStart: e => onDragStart(e, item),
    onClick: () => host.openSession(item.openId).catch(e => host.notify({ kind: 'error', message: extractError(e, lang) })),
    role: 'button', tabIndex: 0,
    onKeyDown: e => { if (e.key === 'Enter') host.openSession(item.openId) },
    style: {
      position: 'relative', display: 'flex', flexDirection: 'column', gap: 5, padding: '8px 9px', borderRadius: 8,
      cursor: 'grab', background: 'var(--ui-bg-elevated, var(--ui-bg-card))',
      border: `1px solid ${rejected ? 'var(--ui-red)' : 'var(--ui-stroke-secondary)'}`,
      opacity: item.archived ? 0.6 : c && !c.classified ? 0.8 : 1
    }
  },
  rejected ? h('div', {
    role: 'alert',
    style: {
      fontSize: 11, color: 'var(--ui-red)', background: tint('--ui-red', 12), borderRadius: 5, padding: '3px 6px'
    }
  }, t(lang, 'rejected', { reason: backendText(rejected, lang) })) : null,
  h('div', {
    style: { fontSize: 12.5, fontWeight: 500, color: 'var(--ui-text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }
  }, item.title),
  h('div', { style: { display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' } },
    h(Badge, { sessionId: item.id, card: c, mode, settings, subagents: item.subagents }), ...labelBadges),
  h('div', { style: { display: 'flex', gap: 8, fontSize: 10.5, color: 'var(--ui-text-tertiary)', flexWrap: 'wrap' } },
    c?.model_tool || item.meta?.model ? h('span', { title: t(lang, 'modelTool') }, c?.model_tool || item.meta.model) : null,
    c ? h('span', null, t(lang, 'round', { n: c.rounds ?? 0 })) : null,
    c ? h('span', { title: t(lang, 'timeInState') }, formatDuration(c.time_in_state, lang)) : null,
    item.archived ? h('span', null, t(lang, 'archivedTag')) : null),
  c?.stale ? h('div', { style: { fontSize: 10.5, color: 'var(--ui-orange)' } }, t(lang, 'stale')) : null,
  c?.needs_rewrite ? h('div', { style: { fontSize: 10.5, color: 'var(--ui-orange)' } }, `⚠ ${backendText(c.note || REWRITE_NOTE, lang)}`) : null,
  h(ActivityLines, { card: c, now: now ?? Date.now() / 1000 }),
  h(SubagentList, { list: item.subagents, now: now ?? Date.now() / 1000 }))
}

function ColumnHeader({ stage, count, wip }) {
  const lang = useActiveLang()
  const over = stage === REVIEW && wip.over
  return h('div', {
    style: {
      display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 8px', borderRadius: 6,
      fontSize: 12, fontWeight: 600, color: over ? 'var(--ui-red)' : 'var(--ui-text-secondary)',
      background: over ? tint('--ui-red', 14) : 'transparent',
      borderTop: `2px solid var(${over ? '--ui-red' : STAGE_VAR[stage]})`
    },
    title: stage === REVIEW ? t(lang, over ? 'wipOver' : 'wipLimit', { n: wip.limit }) : undefined
  },
  h('span', null, stageLabel(stage, lang)),
  h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, stage === REVIEW ? `${wip.n}/${wip.limit}` : String(count)))
}

function BoardPage() {
  const [text, setText] = useState('')
  const [storedFilters, setFilters] = usePersisted('filters', EMPTY_FILTERS)
  const filters = useMemo(() => normalizeFilters(storedFilters), [storedFilters])
  const [waitingOnMe, setWaitingOnMe] = usePersisted('waitingOnMe', false)
  const [showArchived, setShowArchived] = usePersisted('showArchived', false)
  const [hideUnclassified, setHideUnclassified] = usePersisted('hideUnclassified', false)
  const [groupPref, setGroupPref] = usePersisted('groupBy', null)
  const [rejected, setRejected] = useState({})
  const [dragOver, setDragOver] = useState(null)
  const q = useBoard(showArchived)
  const settings = q.data?.settings || {}
  const lang = useLang(settings, q.data?.system_language)
  usePaletteSync(q.data?.settings, q.data?.system_language)
  const groupBy = groupPref || settings.default_grouping || 'none'
  const mode = settings.badge_text || 'short'
  const all = useMemo(() => buildItems(q.data, { showArchived }), [q.data, showArchived])
  const visible = useMemo(() => filterItems(all, { ...filters, text, waitingOnMe, hideUnclassified }),
    [all, filters, text, waitingOnMe, hideUnclassified])
  const lanes = useMemo(() => groupItems(visible, groupBy, lang), [visible, groupBy, lang])
  const wip = wipState(all, settings.wip_limit_review || 3)
  const filterCount = filters.substates.length + Object.values(filters.labels).reduce((n, l) => n + (l?.length || 0), 0)
  const groupings = groupingOptions(lang)

  const onDragStart = (e, item) => {
    e.dataTransfer.setData('text/plain', JSON.stringify({ id: item.id, from: stageOf(item) }))
    e.dataTransfer.effectAllowed = 'move'
  }
  const onDrop = async (e, stage) => {
    e.preventDefault()
    setDragOver(null)
    let payload
    try { payload = JSON.parse(e.dataTransfer.getData('text/plain')) } catch { return }
    if (!payload?.id || payload.from === stage) return
    try {
      await sendCardChange(payload.id, '/stage', { stage })
    } catch (err) {
      const msg = extractError(err, lang)  // raw reason; KanbanCard translates known messages
      setRejected(r => ({ ...r, [payload.id]: msg }))
      CTX.setTimeout(() => setRejected(r => { const n = { ...r }; delete n[payload.id]; return n }), 6000)
    }
  }

  const { Popover, PopoverTrigger, PopoverContent, SearchField, Select, SelectTrigger, SelectValue, SelectContent, SelectItem } = sdk
  const header = h('div', {
    style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '12px 16px 8px' }
  },
  h('div', { style: { fontSize: 15, fontWeight: 600, color: 'var(--ui-text-primary)', marginRight: 6 } }, t(lang, 'pageTitle')),
  h('span', { style: { fontSize: 12, color: 'var(--ui-text-tertiary)' } }, t(lang, 'sessions', { shown: visible.length, total: all.length })),
  h('div', { style: { flex: 1 } }),
  SearchField
    ? h('div', { style: { width: 220 } }, h(SearchField, { placeholder: t(lang, 'search'), value: text, onChange: setText, onClear: () => setText('') }))
    : h('input', { value: text, placeholder: t(lang, 'search'), onChange: e => setText(e.target.value) }),
  h(ToggleButton, { active: waitingOnMe, onClick: () => setWaitingOnMe(!waitingOnMe), title: t(lang, 'waitingOnMeTitle') }, t(lang, 'waitingOnMe')),
  Popover
    ? h(Popover, null,
      h(PopoverTrigger, { asChild: true }, h('span', null, h(ToggleButton, { active: filterCount > 0 }, filterCount ? t(lang, 'filtersN', { n: filterCount }) : t(lang, 'filters')))),
      h(PopoverContent, { align: 'end' }, h(FilterPanel, { filters, setFilters, lang })))
    : null,
  h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--ui-text-secondary)' } },
    t(lang, 'groupBy'),
    Select
      ? h(Select, { value: groupBy, onValueChange: v => setGroupPref(v) },
        h(SelectTrigger, { style: { minWidth: 120, height: 28 } }, h(SelectValue, null)),
        h(SelectContent, null, groupings.map(g => h(SelectItem, { key: g.id, value: g.id }, g.label))))
      : h('select', { value: groupBy, onChange: e => setGroupPref(e.target.value) },
        groupings.map(g => h('option', { key: g.id, value: g.id }, g.label)))),
  h(ToggleButton, { active: hideUnclassified, onClick: () => setHideUnclassified(!hideUnclassified) }, t(lang, 'hideUnclassified')),
  h(ToggleButton, { active: showArchived, onClick: () => setShowArchived(!showArchived) }, t(lang, 'showArchived')))

  if (q.isError) {
    return withLang(lang, h('div', { style: { padding: 24, fontSize: 13, color: 'var(--ui-text-secondary)' } },
      header, h('p', null, t(lang, 'boardError', { error: backendText(extractError(q.error, lang), lang) })),
      h('p', null, t(lang, 'backendHint'))))
  }

  const grid = { display: 'grid', gridTemplateColumns: `repeat(${STAGES.length}, minmax(190px, 1fr))`, gap: 8 }
  const columnHeaders = h('div', {
    style: { ...grid, position: 'sticky', top: 0, zIndex: 1, padding: '4px 0 6px', background: 'var(--ui-bg-editor, transparent)' }
  }, STAGES.map(s => h(ColumnHeader, { key: s, stage: s, count: visible.filter(i => stageOf(i) === s).length, wip })))

  const laneViews = lanes.map(lane => h('div', { key: lane.key, style: { display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 14 } },
    lane.title ? h('div', {
      style: { fontSize: 12, fontWeight: 600, color: 'var(--ui-text-secondary)', padding: '4px 2px', borderBottom: '1px solid var(--ui-stroke-secondary)' }
    }, `${lane.title} · ${lane.items.length}`) : null,
    h('div', { style: grid }, STAGES.map(stage => {
      const cellId = `${lane.key}|${stage}`
      return h('div', {
        key: stage,
        onDragOver: e => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (dragOver !== cellId) setDragOver(cellId) },
        onDragLeave: () => setDragOver(d => (d === cellId ? null : d)),
        onDrop: e => onDrop(e, stage),
        style: {
          display: 'flex', flexDirection: 'column', gap: 6, minHeight: 60, padding: 4, borderRadius: 8,
          background: dragOver === cellId ? tint('--ui-accent', 10) : tint('--ui-text-quaternary', 5)
        }
      }, lane.items.filter(i => stageOf(i) === stage).map(item => h(KanbanCard, {
        key: item.id, item, mode, rejected: rejected[item.id], onDragStart, now: q.data?.now, settings
      })))
    }))))

  return withLang(lang, h('div', { style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 } },
    header,
    h('div', { style: { flex: 1, minHeight: 0, overflow: 'auto', padding: '0 16px 16px' } },
      h('div', { style: { minWidth: STAGES.length * 198 } },
        columnHeaders,
        q.isLoading ? h('div', { style: { padding: 16, fontSize: 12, color: 'var(--ui-text-tertiary)' } }, t(lang, 'loading')) : laneViews))))
}

// ── settings page ──────────────────────────────────────────────────────────────────────────────
const listToText = l => (Array.isArray(l) ? l.join('\n') : '')
const textToList = text => String(text).split(/[\n,]/).map(s => s.trim()).filter(Boolean)
const toDraft = s => ({ ...s, read_tools: listToText(s.read_tools), write_tools: listToText(s.write_tools), test_patterns: listToText(s.test_patterns) })

// Draft → PUT /settings body. 'language' is always one of auto|tr|en.
// `server` = settings as loaded from the backend: a gateway still running an older plugin version rejects unknown
// keys with 422, so `language` is sent only when the backend already has that setting.
export function settingsPayload(draft, server = { language: 'auto' }) {
  const body = {
    wip_limit_review: Number(draft.wip_limit_review), stale_minutes: Number(draft.stale_minutes),
    read_tools: textToList(draft.read_tools), write_tools: textToList(draft.write_tools),
    test_patterns: String(draft.test_patterns ?? '').split('\n').map(s => s.trim()).filter(Boolean),
    default_grouping: draft.default_grouping, badge_text: draft.badge_text,
    badge_activity: draft.badge_activity !== false,
    language: LANGUAGES.includes(draft.language) ? draft.language : 'auto'
  }
  if (!server || !('language' in server)) delete body.language
  return body
}

function Field({ label, hint, children }) {
  return h('label', { style: { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12.5, color: 'var(--ui-text-primary)' } },
    h('span', { style: { fontWeight: 500 } }, label),
    children,
    hint ? h('span', { style: { fontSize: 11.5, color: 'var(--ui-text-tertiary)' } }, hint) : null)
}

const inputStyle = {
  font: 'inherit', fontSize: 12.5, padding: '5px 8px', borderRadius: 6, color: 'var(--ui-text-primary)',
  background: 'var(--ui-bg-input, transparent)', border: '1px solid var(--ui-stroke-secondary)'
}

function SettingsPage() {
  const q = sdk.useQuery({ queryKey: [...QK, 'settings'], queryFn: () => CTX.rest('/settings').then(res => { noteBackend(res); return res }) })
  const [edited, setDraft] = useState(null)
  const [status, setStatus] = useState(null)  // null | { ok, text }
  // The draft starts from the server settings until the first edit (no effect needed, so it renders at once).
  const draft = edited ?? (q.data?.settings ? toDraft(q.data.settings) : null)
  // The page follows the language picked in the draft, so the switch is visible before saving.
  const lang = useLang(draft ?? q.data?.settings, q.data?.system_language)
  usePaletteSync(q.data?.settings, q.data?.system_language)
  if (q.isError) return withLang(lang, h('div', { style: { padding: 16, fontSize: 13 } }, t(lang, 'settings.loadError', { error: extractError(q.error, lang) })))
  if (!draft) return withLang(lang, h('div', { style: { padding: 16, fontSize: 13, color: 'var(--ui-text-tertiary)' } }, t(lang, 'loading')))
  const set = (k, v) => setDraft({ ...draft, [k]: v })
  const save = async () => {
    setStatus(null)
    try {
      await CTX.rest('/settings', { method: 'PUT', body: settingsPayload(draft, q.data?.settings) })
      setStatus({ ok: true, key: 'settings.saved' })
      invalidate()
    } catch (e) {
      setStatus({ ok: false, key: 'settings.error', error: backendText(extractError(e, lang), lang) })
    }
  }
  const seg = (k, options, fallback) => sdk.SegmentedControl
    ? h(sdk.SegmentedControl, { options, value: draft[k] ?? fallback, onChange: v => set(k, v), sizing: 'content' })
    : h('select', { value: draft[k] ?? fallback, onChange: e => set(k, e.target.value), style: inputStyle },
      options.map(o => h('option', { key: o.id, value: o.id }, o.label)))
  const S = key => t(lang, `settings.${key}`)
  return withLang(lang, h('div', { style: { display: 'flex', flexDirection: 'column', gap: 16, padding: '8px 4px', maxWidth: 560 } },
    h(Field, { label: S('language'), hint: S('languageHint') },
      seg('language', [{ id: 'auto', label: S('langAuto') }, { id: 'tr', label: S('langTr') }, { id: 'en', label: S('langEn') }], 'auto')),
    h(Field, { label: S('wip'), hint: S('wipHint') },
      h('input', { type: 'number', min: 1, value: draft.wip_limit_review, onChange: e => set('wip_limit_review', e.target.value), style: { ...inputStyle, width: 100 } })),
    h(Field, { label: S('stale'), hint: S('staleHint') },
      h('input', { type: 'number', min: 1, value: draft.stale_minutes, onChange: e => set('stale_minutes', e.target.value), style: { ...inputStyle, width: 100 } })),
    h(Field, { label: S('readTools'), hint: S('readToolsHint') },
      h('textarea', { rows: 5, value: draft.read_tools, onChange: e => set('read_tools', e.target.value), style: inputStyle })),
    h(Field, { label: S('writeTools'), hint: S('writeToolsHint') },
      h('textarea', { rows: 4, value: draft.write_tools, onChange: e => set('write_tools', e.target.value), style: inputStyle })),
    h(Field, { label: S('testPatterns'), hint: S('testPatternsHint') },
      h('textarea', { rows: 5, value: draft.test_patterns, onChange: e => set('test_patterns', e.target.value), style: { ...inputStyle, fontFamily: 'var(--font-mono, monospace)' } })),
    h(Field, { label: S('defaultGrouping') }, seg('default_grouping', groupingOptions(lang))),
    h(Field, { label: S('badgeText'), hint: S('badgeTextHint') },
      seg('badge_text', [{ id: 'short', label: S('short') }, { id: 'long', label: S('long') }])),
    h(Field, { label: S('badgeActivity'), hint: S('badgeActivityHint') },
      sdk.SegmentedControl
        ? h(sdk.SegmentedControl, {
          options: [{ id: 'on', label: S('on') }, { id: 'off', label: S('off') }],
          value: draft.badge_activity === false ? 'off' : 'on', onChange: v => set('badge_activity', v === 'on'), sizing: 'content'
        })
        : h('input', { type: 'checkbox', checked: draft.badge_activity !== false, onChange: e => set('badge_activity', e.target.checked) })),
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
      sdk.Button ? h(sdk.Button, { onClick: save, size: 'sm' }, S('save')) : h('button', { type: 'button', onClick: save }, S('save')),
      status ? h('span', { style: { fontSize: 12, color: status.ok ? 'var(--ui-text-tertiary)' : 'var(--ui-red)' } },
        t(lang, status.key, { error: status.error })) : null)))
}

// ── registration ───────────────────────────────────────────────────────────────────────────────
// ── session files pane (right panel tab) ───────────────────────────────────────────────────────
// Files the focused session produced (write_file / patch / MEDIA:), newest first; a click opens the file in
// VS Code through the backend, which only accepts paths recorded for that session.
const FILES_REFRESH_MS = 5000

export async function openSessionFile(sessionId, path, lang = DEFAULT_LANG) {
  try {
    return await CTX.rest(`/files/${enc(sessionId)}/open`, { method: 'POST', body: { path } })
  } catch (error) {
    host.notify?.({ kind: 'error', message: t(lang, 'filesOpenFailed'), detail: extractError(error, lang) })
    return null
  }
}

function useFocusedSessionId() {
  const atom = host.state?.focusedStoredSessionId
  const value = atom && typeof sdk.useValue === 'function' ? sdk.useValue(atom) : null
  return value || null
}

function useSettingsQuery() {
  return sdk.useQuery({ queryKey: [...QK, 'settings'], queryFn: () => CTX.rest('/settings').then(res => { noteBackend(res); return res }) })
}

const fileMuted = { color: 'var(--ui-text-tertiary)' }

function FileRow({ file, sessionId, lang }) {
  const gone = file.exists === false
  const open = () => { if (!gone) openSessionFile(sessionId, file.path, lang) }
  return h('div', {
    role: gone ? undefined : 'button',
    tabIndex: gone ? undefined : 0,
    title: gone ? t(lang, 'filesGone') : `${t(lang, 'filesOpen')}: ${file.path}`,
    onClick: open,
    onKeyDown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open() } },
    style: {
      display: 'flex', alignItems: 'baseline', gap: 6, padding: '4px 10px', fontSize: 12.5, lineHeight: '18px',
      cursor: gone ? 'default' : 'pointer', opacity: gone ? 0.5 : 1, minWidth: 0, borderRadius: 4
    }
  },
  h('span', { style: { fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flexShrink: 1, minWidth: 40 } }, file.name),
  h('span', { style: { ...fileMuted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', flex: 1, minWidth: 0, fontSize: 11.5 } }, file.dir || ''),
  h('span', { style: { ...fileMuted, fontSize: 11, whiteSpace: 'nowrap' } }, clock(file.last_at)),
  h('span', { style: { fontSize: 11, whiteSpace: 'nowrap', color: file.kind === 'created' ? 'var(--ui-green)' : file.kind === 'media' ? 'var(--ui-purple)' : 'var(--ui-text-secondary)' } },
    t(lang, `fileKind.${file.kind}`)))
}

// The visible tab title (the host renders `tabTitle`; `tabTitleText` is only for menus / drag ghosts).
function FilesTabTitle() {
  const settings = useSettingsQuery()
  return t(useLang(settings.data?.settings, settings.data?.system_language), 'filesTab')
}

export function SessionFilesPane({ sessionId } = {}) {
  const focused = useFocusedSessionId()
  const sid = sessionId === undefined ? focused : sessionId
  const settings = useSettingsQuery()
  const lang = useLang(settings.data?.settings, settings.data?.system_language)
  const q = sdk.useQuery({
    queryKey: [...QK, 'files', sid],
    queryFn: () => CTX.rest(`/files/${enc(sid)}`),
    enabled: !!sid,
    refetchInterval: FILES_REFRESH_MS,
    staleTime: 2000
  })
  const note = text => h('div', { style: { padding: '10px 12px', fontSize: 12.5, ...fileMuted } }, text)
  let body
  if (!sid) body = note(t(lang, 'filesNoSession'))
  else if (q.isError) body = note(extractError(q.error, lang))
  else if (!q.data) body = note(t(lang, 'loading'))
  else if (!(q.data.files || []).length) body = note(t(lang, 'filesEmpty'))
  else body = h(Fragment, null, ...q.data.files.map(file => h(FileRow, { key: file.path, file, sessionId: sid, lang })))
  return withLang(lang, h('div', { style: { height: '100%', overflowY: 'auto', paddingTop: 4 } }, body))
}

// ── background processes pane (right panel tab) ────────────────────────────────────────────────
// Background processes of ALL sessions (terminal background=true): running first, then the ones that finished in the
// last 30 min. Each row: what it is (description), project · session, command; Open (first port) and Stop while running.
// The same query feeds the green running count on the session row badge (one shared poller).
const PROCS_REFRESH_MS = 3000
const PROCS_KEY = [...QK, 'procs-all']
const PROC_DOT = { running: 'var(--ui-green)', exited: 'var(--ui-text-quaternary)', stopped: 'var(--ui-yellow)', unknown: 'var(--ui-text-quaternary)' }

function useAllProcesses() {
  return sdk.useQuery({ queryKey: PROCS_KEY, queryFn: () => CTX.rest('/processes'), refetchInterval: PROCS_REFRESH_MS, staleTime: 1000 })
}

// Rows carry the session's lineage root; a session row knows its ids (tip + root + aliases) → match any of them.
function runningProcCount(data, ids) {
  const set = new Set((ids || []).filter(Boolean))
  if (!data || !set.size) return 0
  return (data.processes || []).filter(p => set.has(p.session_id) && p.state === 'running').length
}

export function procsBadgeText(n, lang = DEFAULT_LANG) {
  return n === 1 ? t(lang, 'procsBadgeOne') : t(lang, 'procsBadge', { n })
}

// The focused id can be a compaction alias while GET /processes rows carry the lineage root: resolve it once per
// session (its own long-lived query, so the list keeps a single shared 3 s poller).
const PROC_ROOT_STALE_MS = 10 * 60 * 1000
const procRootKey = sid => [...QK, 'procs-root', sid]
export function fetchProcessRoot(sid) {
  return sdk.queryClient.fetchQuery({ queryKey: procRootKey(sid), queryFn: () => CTX.rest(`/processes/root/${enc(sid)}`), staleTime: PROC_ROOT_STALE_MS })
}
function useProcessRoot(sid) {
  const q = sdk.useQuery({
    queryKey: procRootKey(sid), queryFn: () => CTX.rest(`/processes/root/${enc(sid)}`),
    enabled: !!sid, staleTime: PROC_ROOT_STALE_MS, refetchInterval: false
  })
  return q.data?.root || null
}
const PROC_TICK_MS = 30000

// Stops in flight (proc_id): a stop can take up to 5 s; a second click meanwhile is ignored (it would get a 409).
const STOPPING = new Set()

export async function stopSessionProcess(sessionId, procId, lang = DEFAULT_LANG) {
  if (STOPPING.has(procId)) return null
  STOPPING.add(procId)
  try {
    return await CTX.rest(`/processes/${enc(sessionId)}/stop`, { method: 'POST', body: { proc_id: procId } })
  } catch (error) {
    host.notify?.({ kind: 'error', message: t(lang, 'procsStopFailed'), detail: extractError(error, lang) })
    return null
  } finally {
    STOPPING.delete(procId)
    sdk.queryClient?.invalidateQueries?.({ queryKey: PROCS_KEY })
  }
}

function openProcessPort(port) {
  const url = `http://127.0.0.1:${port}`
  const external = CTX?.os?.openExternal
  if (typeof external === 'function') {
    Promise.resolve(external(url)).then(ok => { if (ok === false) window.open(url, '_blank') }).catch(() => window.open(url, '_blank'))
  } else window.open(url, '_blank')
}

export function procStateText(proc, lang = DEFAULT_LANG) {
  const state = PROC_DOT[proc.state] ? proc.state : 'unknown'
  const label = t(lang, `procState.${state}`)
  return state === 'exited' && proc.exit_code != null ? `${label} · ${proc.exit_code}` : label
}

// Right-aligned time text: running → "{dur} · since HH:MM"; finished → "<state>[ · code] · {dur}" (a dead row
// without a stored end shows no duration — a now-based one would keep growing); unknown → just the label.
export function procSinceText(proc, lang = DEFAULT_LANG, now = Date.now() / 1000) {
  const state = PROC_DOT[proc.state] ? proc.state : 'unknown'
  const started = Number(proc.started_at) || 0
  if (state === 'running') return started ? t(lang, 'procsSince', { dur: spanText(now - started, lang), time: clock(started) }) : t(lang, 'procState.running')
  const label = procStateText(proc, lang)
  if (state === 'unknown' || !started || !proc.ended_at) return label
  return `${label} · ${spanText(proc.ended_at - started, lang)}`
}

const procMuted = { color: 'var(--ui-text-tertiary)' }
const procBtn = { fontSize: 11.5, padding: '1px 9px', borderRadius: 5, border: '1px solid var(--ui-stroke-primary)', background: 'var(--ui-bg-elevated, transparent)', color: 'var(--ui-text-primary)', cursor: 'pointer', whiteSpace: 'nowrap' }
const ellipsis = { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }

function ProcessRow({ proc, current, lang }) {
  const state = PROC_DOT[proc.state] ? proc.state : 'unknown'
  const running = state === 'running'
  const ports = running ? (proc.ports || []) : []
  const [, setPending] = useState(false)
  const stopping = STOPPING.has(proc.proc_id)
  const onStop = () => {
    setPending(true)
    stopSessionProcess(proc.session_id, proc.proc_id, lang).finally(() => setPending(false))
  }
  const btn = (label, onClick, disabled = false, extra = {}) => h('button', {
    type: 'button', onClick, disabled, style: { ...procBtn, ...extra, ...(disabled ? { opacity: 0.5, cursor: 'default' } : {}) }
  }, label)
  const what = proc.description || proc.command || proc.proc_id
  const sid = String(proc.session_id || '')
  const title = proc.session_title || (sid.length > 8 ? `…${sid.slice(-6)}` : sid)
  const indent = { marginLeft: 16 }
  return h('div', {
    'data-proc': proc.proc_id,
    style: {
      padding: '9px 12px', borderBottom: '1px solid var(--ui-stroke-tertiary, var(--ui-stroke-primary))', minWidth: 0,
      background: current && running ? 'color-mix(in srgb, var(--ui-accent) 5%, transparent)' : undefined
    }
  },
  h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 } },
    h('span', { 'aria-hidden': true, style: { width: 8, height: 8, borderRadius: '50%', background: PROC_DOT[state], flexShrink: 0 } }),
    h('span', {
      title: what,
      style: { ...ellipsis, fontSize: 13, fontWeight: running ? 600 : 500, color: running ? 'var(--ui-text-primary)' : 'var(--ui-text-secondary)', flex: 1 }
    }, what),
    h('span', { style: { marginLeft: 'auto', fontSize: 11.5, whiteSpace: 'nowrap', color: 'var(--ui-text-secondary)', fontVariantNumeric: 'tabular-nums', flexShrink: 0 } },
      procSinceText(proc, lang))),
  h('div', { style: { ...indent, marginTop: 3, display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--ui-text-secondary)', minWidth: 0 } },
    proc.project ? h('span', { style: { background: 'color-mix(in srgb, var(--ui-text-primary) 6%, transparent)', borderRadius: 4, padding: '0 5px', color: 'var(--ui-text-primary)', whiteSpace: 'nowrap', flexShrink: 0 } }, proc.project) : null,
    h('span', { title: proc.session_title || sid, style: { ...ellipsis, flexShrink: 1 } }, `· ${title}`),
    current ? h('span', { 'aria-hidden': true, style: { color: 'var(--ui-accent)', flexShrink: 0 } }, '·') : null,
    current ? h('span', { style: { color: 'var(--ui-accent)', fontWeight: 600, whiteSpace: 'nowrap', flexShrink: 0 } }, t(lang, 'procsCurrent')) : null),
  running && proc.command ? h('div', {
    title: proc.command,
    style: { ...indent, ...ellipsis, ...procMuted, marginTop: 4, fontFamily: 'var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)', fontSize: 11 }
  }, proc.command) : null,
  running ? h('div', { style: { ...indent, marginTop: 6, display: 'flex', gap: 6 } },
    ports.length ? btn(t(lang, 'procsOpen', { port: ports[0] }), () => openProcessPort(ports[0])) : null,
    btn(t(lang, 'procsStop'), onStop, stopping, { color: 'var(--ui-red)' })) : null)
}

function ProcessesTabTitle() {
  const settings = useSettingsQuery()
  return t(useLang(settings.data?.settings, settings.data?.system_language), 'procsTab')
}

// `sessionId` overrides the focused session (tests / preview); `initialFilter` 'all' | 'mine'.
export function ProcessesPane({ sessionId, initialFilter = 'all' } = {}) {
  const focused = useFocusedSessionId()
  const sid = sessionId === undefined ? focused : sessionId
  const settings = useSettingsQuery()
  const lang = useLang(settings.data?.settings, settings.data?.system_language)
  const q = useAllProcesses()
  const root = useProcessRoot(sid)
  const isMine = p => !!sid && (p.session_id === sid || (!!root && p.session_id === root))
  const [filter, setFilter] = useState(initialFilter)
  // Re-render every 30 s so running durations advance even when a refetch returns identical data.
  const [, setTick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setTick(n => n + 1), PROC_TICK_MS)
    return () => clearInterval(id)
  }, [])
  const mine = filter === 'mine' && !!sid
  const note = (text, extra = {}) => h('div', { style: { padding: '10px 12px', fontSize: 12.5, ...procMuted, ...extra } }, text)
  // A failed refetch (e.g. gateway restart) keeps the cached list; the error replaces it only when nothing is cached.
  if (q.isError && !q.data) return withLang(lang, note(extractError(q.error, lang)))
  if (!q.data) return withLang(lang, note(t(lang, 'loading')))
  const staleNote = q.isError ? note(extractError(q.error, lang), { fontSize: 11, padding: '0 12px 4px' }) : null
  const all = q.data.processes || []
  const runningAll = Number.isFinite(q.data.running) ? q.data.running : all.filter(p => p.state === 'running').length
  const rows = mine ? all.filter(isMine) : all
  const chip = (id, label, disabled = false) => {
    const on = (id === 'mine') === mine
    return h('button', {
      type: 'button', disabled, onClick: () => setFilter(id), 'aria-pressed': on,
      style: {
        fontSize: 11, padding: '2px 8px', borderRadius: 10, border: 'none', cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.5 : 1, whiteSpace: 'nowrap',
        background: on ? 'color-mix(in srgb, var(--ui-accent) 14%, transparent)' : 'color-mix(in srgb, var(--ui-text-primary) 6%, transparent)',
        color: on ? 'var(--ui-accent)' : 'var(--ui-text-secondary)'
      }
    }, label)
  }
  const header = h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, padding: '10px 12px 6px', fontSize: 12, ...procMuted } },
    h('span', { style: { fontWeight: 600, fontSize: 12.5, color: 'var(--ui-text-primary)' } }, t(lang, 'procsHeader')),
    h('span', null, `· ${t(lang, 'procsRunningCount', { n: runningAll })}`),
    h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 4 } },
      chip('all', t(lang, 'procsFilterAll')), chip('mine', t(lang, 'procsFilterMine'), !sid)))
  const group = label => h('div', { style: { padding: '8px 12px 2px', fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '.05em', ...procMuted } }, label)
  const row = proc => h(ProcessRow, { key: proc.proc_id, proc, current: isMine(proc), lang })
  const running = rows.filter(p => p.state === 'running'), done = rows.filter(p => p.state !== 'running')
  let body
  if (!rows.length) body = note(t(lang, 'procsEmpty'))
  else {
    body = h(Fragment, null,
      running.length ? group(t(lang, 'procsGroupRunning')) : null, ...running.map(row),
      done.length ? group(t(lang, 'procsGroupDone')) : null, ...done.map(row),
      note(t(lang, 'procsFooter'), { fontSize: 11, padding: '8px 12px' }))
  }
  return withLang(lang, h('div', { style: { height: '100%', overflowY: 'auto' } }, header, staleNote, body))
}

// ── project chats pane (right panel, under Files) ──────────────────────────────────────────────
// Only the chats of one project, so the core sidebar can be hidden. Data comes from the host's own project
// RPCs (projects.list → active project, projects.project_sessions → that project's rows), the same source the
// sidebar uses. The base pane always shows Home; picking a project in its header opens that project in its own
// host tab beside it (openProjectTab). Separate query prefix: card.changed invalidations must not refetch it.
const PQK = ['session-board-projects']
// projects.list is cheap (project rows + active pointer) and the only way to see the sidebar enter another
// project, so it polls. projects.project_sessions rebuilds the whole tree server-side: it refetches on
// sessions.changed / projects.changed (register()), focus and a slow safety interval only.
const PROJ_LIST_MS = 3000
const PROJ_ROWS_MS = 60000
const PROJ_EVENT_THROTTLE_MS = 2500

export function fmtTokens(n) {
  n = Number(n) || 0
  if (n >= 1e6) return `${+(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `${+(n / 1e3).toFixed(1)}k`
  return String(n)
}

// `ts` in epoch seconds (session rows); compact like the sidebar row.
export function relTime(ts, nowMs = Date.now(), lang = DEFAULT_LANG) {
  const sec = Math.max(0, nowMs / 1000 - (Number(ts) || 0))
  const tr = lang === 'tr'
  if (sec < 60) return tr ? 'şimdi' : 'now'
  const m = Math.floor(sec / 60)
  if (m < 60) return tr ? `${m} dk` : `${m}m`
  const hrs = Math.floor(m / 60)
  if (hrs < 24) return tr ? `${hrs} sa` : `${hrs}h`
  const d = Math.floor(hrs / 24)
  return tr ? `${d} g` : `${d}d`
}

const recencyOf = s => Number(s.last_active || s.started_at || 0)
// Same key as core (profile-qualified compression lineage).
const lineageOf = s => `${(s.profile || '').trim() || 'default'}::${(s._lineage_root_id || '').trim() || s.id}`
// Same nesting rule as core (lib/session-branch-tree.ts): /new resets stay top-level, /branch nests.
const forkParentOf = s => {
  if ((s._reset_from || '').trim()) return null
  return (s._branched_from || '').trim() || (s.parent_session_id || '').trim() || null
}

// project_sessions payload → [{ session, stem }] in sidebar order.
export function flattenProjectSessions(project) {
  const all = []
  const seen = new Set()
  for (const repo of project?.repos || []) {
    for (const group of repo.groups || []) {
      for (const s of group.sessions || []) {
        if (s?.id && !seen.has(s.id)) { seen.add(s.id); all.push(s) }
      }
    }
  }
  // One row per compression lineage: the freshest tip that nothing else continues from.
  const byLineage = new Map()
  for (const s of all) {
    const key = lineageOf(s)
    byLineage.set(key, [...(byLineage.get(key) || []), s])
  }
  const rows = []
  const aliasTo = new Map()
  for (const group of byLineage.values()) {
    const continued = new Set(group.map(s => (s.parent_session_id || '').trim()))
    const score = s => (continued.has(s.id) ? -Infinity : Math.max(Number(s.last_active) || 0, Number(s.started_at) || 0))
    const win = group.reduce((a, b) => (score(b) > score(a) ? b : a))
    rows.push(win)
    for (const s of group) aliasTo.set(s.id, win)
    const rootId = (win._lineage_root_id || '').trim()
    if (rootId) aliasTo.set(rootId, win)
  }
  const children = new Map()
  const nested = new Set()
  for (const s of rows) {
    const pid = forkParentOf(s)
    const parent = pid ? aliasTo.get(pid) : null
    if (!parent || lineageOf(parent) === lineageOf(s)) continue
    nested.add(s.id)
    children.set(parent.id, [...(children.get(parent.id) || []), s])
  }
  for (const list of children.values()) list.sort((a, b) => recencyOf(b) - recencyOf(a))
  const memo = new Map()
  const groupRecency = s => {
    if (memo.has(s.id)) return memo.get(s.id)
    memo.set(s.id, recencyOf(s))
    const v = (children.get(s.id) || []).reduce((acc, c) => Math.max(acc, groupRecency(c)), recencyOf(s))
    memo.set(s.id, v)
    return v
  }
  const out = []
  const emitted = new Set()
  const emit = (s, stem) => {
    if (emitted.has(s.id)) return
    emitted.add(s.id)
    out.push(stem ? { session: s, stem } : { session: s })
    const kids = children.get(s.id) || []
    kids.forEach((c, i) => emit(c, i === kids.length - 1 ? '└─ ' : '├─ '))
  }
  rows.filter(s => !nested.has(s.id))
    .map((s, i) => ({ s, i }))
    .sort((a, b) => groupRecency(b.s) - groupRecency(a.s) || a.i - b.i)
    .forEach(({ s }) => emit(s))
  for (const s of rows) if (!emitted.has(s.id)) out.push({ session: s })
  return out
}

function useProfile() {
  const atom = host.state?.profile
  return (atom && typeof sdk.useValue === 'function' ? sdk.useValue(atom) : null) || null
}
const withProfile = (params, profile) => (profile ? { ...params, profile } : params)

function useProjectList(profile) {
  return sdk.useQuery({
    queryKey: [...PQK, 'list', ...(profile ? [profile] : [])], queryFn: () => host.request('projects.list', withProfile({}, profile)),
    refetchInterval: PROJ_LIST_MS, refetchOnWindowFocus: true
  })
}

function useProjectSessions(pid, profile) {
  return sdk.useQuery({
    queryKey: [...PQK, 'sessions', pid, ...(profile ? [profile] : [])], enabled: !!pid,
    queryFn: () => host.request('projects.project_sessions', withProfile({ project_id: pid }, profile)),
    refetchInterval: PROJ_ROWS_MS, refetchOnWindowFocus: true
  })
}

// ── project tabs: one host tab per picked project, stacked beside the base (Home) pane ─────────────────
// Registered at runtime on the live plugin context, so they live only as long as it does: an app restart /
// plugin reload starts with Home alone (user decision). The host's ✕ on one pane of a multi-pane plugin only
// dismisses it (registration stays), so a repeat pick undismisses + reveals the same pane.
const PROJECT_TAB_PREFIX = 'project-tab-'
const BASE_PANE_ID = `${PLUGIN_ID}:project-chats`
const projectTabs = new Map() // project id → { paneId, dispose }

const projectTabLocalId = pid => PROJECT_TAB_PREFIX + String(pid).replace(/[^A-Za-z0-9_-]/g, '_')

export function openProjectTab(pid, name) {
  if (!pid || pid === HOME_ID || !CTX) return null
  const localId = projectTabLocalId(pid)
  const paneId = `${PLUGIN_ID}:${localId}`
  if (!projectTabs.has(pid)) {
    const label = name || String(pid)
    const dispose = CTX.register({
      id: localId, area: sdk.PANES_AREA || 'panes', title: label,
      data: {
        placement: 'right', collapsible: true, dock: { pane: BASE_PANE_ID, pos: 'center' },
        tabTitle: () => jsx(ProjectTabTitle, { projectId: pid, fallback: label }),
        tabTitleText: () => label
      },
      render: () => jsx(ProjectChatsPane, { projectId: pid })
    })
    projectTabs.set(pid, { paneId, dispose })
  }
  try { host.undismissPane?.(paneId) } catch { /* older host */ }
  try { host.revealPane?.(paneId) } catch { /* older host */ }
  return paneId
}

// Follows renames through the (polled) project list.
// ── project windows: a new Hermes window entered in the picked project; this window stays at Home ───────────
// The SDK has no "open a window in project X". The core keeps the entered project in localStorage
// (store/project-scope.ts, key below) and a new window reads it once at boot, so: write the project there, open
// the window (window.hermesDesktop.openWindow, same connection/profile), and the new window's copy of this plugin
// puts the previous value back (consumeWindowHandoff). A timer restores it too if no window consumes it.
// Fragile by nature (core internals): every step is feature-detected and fails closed.
export const SCOPE_KEY = 'hermes.desktop.projectScope'
export const HANDOFF_KEY = 'session-board.windowHandoff'
export const RELAY_TYPE = 'session-board.projectWindow'
const HANDOFF_MAX_AGE_MS = 60000
const HANDOFF_FALLBACK_MS = 30000
let windowProject = null // the project this window was opened for (null = a normal window)
const openWindows = new Map() // window id → project id (presence of other windows, via the desktop relay)
const WINDOW_ID = Math.random().toString(36).slice(2)

const defaultStorage = () => { try { return globalThis.window?.localStorage || null } catch { return null } }
const defaultBridge = () => globalThis.window?.hermesDesktop || null
export const canOpenProjectWindow = (bridge = defaultBridge()) => typeof bridge?.openWindow === 'function'
export const windowProjectId = () => windowProject

function restoreScope(storage, prev) {
  if (prev === null || prev === undefined) storage.removeItem(SCOPE_KEY)
  else storage.setItem(SCOPE_KEY, prev)
}

export function openProjectWindow(pid, { storage = defaultStorage(), bridge = defaultBridge(), now = Date.now(), setTimer = setTimeout, lang } = {}) {
  // HOME_ID is the core's Home bucket scope ('__no_project__'), so a Home window works the same way.
  if (!pid || !storage || !canOpenProjectWindow(bridge)) return null
  const l = lang || resolveLang(null, null, appLocaleNow())
  // This window itself counts: a project window picking its own project must not open a twin.
  if (pid === windowProject || [...openWindows.values()].includes(pid)) {
    host.notify?.({ kind: 'info', message: t(l, pid === HOME_ID ? 'projWindowHomeAlready' : 'projWindowAlready') })
    return 'already'
  }
  // A hand-off still pending (window not booted yet) keeps its original previous value.
  let prev = storage.getItem(SCOPE_KEY)
  try { const pending = JSON.parse(storage.getItem(HANDOFF_KEY) || 'null'); if (pending && 'prev' in pending) prev = pending.prev } catch { /* corrupt */ }
  storage.setItem(SCOPE_KEY, pid)
  storage.setItem(HANDOFF_KEY, JSON.stringify({ pid, prev, at: now }))
  openWindows.set(`pending:${pid}`, pid)
  setTimer(() => {
    openWindows.delete(`pending:${pid}`)
    let h = null
    try { h = JSON.parse(storage.getItem(HANDOFF_KEY) || 'null') } catch { /* corrupt */ }
    if (h && h.pid === pid && h.at === now) { restoreScope(storage, h.prev); storage.removeItem(HANDOFF_KEY) }
  }, HANDOFF_FALLBACK_MS)
  let opening
  try { opening = Promise.resolve(bridge.openWindow()) } catch (e) { opening = Promise.reject(e) }
  opening.then(res => {
    if (res && res.ok === false) throw new Error(res.error || 'openWindow')
  }).catch(err => {
    openWindows.delete(`pending:${pid}`)
    restoreScope(storage, prev); storage.removeItem(HANDOFF_KEY)
    host.notify?.({ kind: 'error', message: t(l, 'projWindowFailed'), detail: String(err?.message || err) })
  })
  return 'opened'
}

// Runs in every window at plugin load (after the core has read the scope): adopt a fresh hand-off, always put
// the shared scope back.
// `session` = this window's own sessionStorage: a plugin reload (Plugins ↻) inside a project window keeps it.
const defaultSession = () => { try { return globalThis.window?.sessionStorage || null } catch { return null } }
const WINDOW_PROJECT_KEY = 'session-board.windowProject'
export function consumeWindowHandoff({ storage = defaultStorage(), session = defaultSession(), now = Date.now() } = {}) {
  windowProject = null
  let h = null
  try { h = JSON.parse(storage?.getItem(HANDOFF_KEY) || 'null') } catch { /* corrupt */ }
  if (h && h.pid) {
    storage.removeItem(HANDOFF_KEY)
    restoreScope(storage, h.prev ?? null)
    if (now - (Number(h.at) || 0) <= HANDOFF_MAX_AGE_MS) {
      windowProject = h.pid
      try { session?.setItem(WINDOW_PROJECT_KEY, h.pid) } catch { /* no session storage */ }
    }
    return windowProject
  }
  try { windowProject = session?.getItem(WINDOW_PROJECT_KEY) || null } catch { windowProject = null }
  return windowProject
}

// Window presence over the desktop relay: project windows announce themselves (and answer queries); every
// window tracks them so the picker can refuse a duplicate. Returns a disposer.
export function startWindowPresence(bridge = defaultBridge()) {
  const relay = bridge?.windowRelay
  if (!relay?.send || !relay?.onMessage) return () => {}
  const announce = () => { if (windowProject) relay.send({ type: RELAY_TYPE, op: 'open', pid: windowProject, wid: WINDOW_ID }) }
  const off = relay.onMessage(msg => {
    if (!msg || msg.type !== RELAY_TYPE) return
    if (msg.op === 'query') announce()
    else if (msg.op === 'open' && msg.pid && msg.wid) { openWindows.delete(`pending:${msg.pid}`); openWindows.set(msg.wid, msg.pid) }
    else if (msg.op === 'closed' && msg.wid) openWindows.delete(msg.wid)
  })
  const bye = () => { if (windowProject) relay.send({ type: RELAY_TYPE, op: 'closed', pid: windowProject, wid: WINDOW_ID }) }
  try { globalThis.window?.addEventListener?.('beforeunload', bye) } catch { /* no window */ }
  relay.send({ type: RELAY_TYPE, op: 'query' })
  announce()
  return () => { bye(); try { off?.() } catch { /* gone */ }; try { globalThis.window?.removeEventListener?.('beforeunload', bye) } catch { /* no window */ } }
}

function ProjectTabTitle({ projectId, fallback }) {
  const list = useProjectList(useProfile())
  const p = (list.data?.projects || []).find(x => x?.id === projectId)
  return p?.name || p?.label || fallback
}

function ProjectChatsTabTitle() {
  const settings = useSettingsQuery()
  return t(useLang(settings.data?.settings, settings.data?.system_language), 'projTab')
}

const projMuted = { color: 'var(--ui-text-tertiary)' }
// The core's synthetic Home bucket (tui_gateway/project_tree.py NO_PROJECT_ID): chats in no project.
// projects.list does not carry it, projects.project_sessions answers it like any project.
export const HOME_ID = '__no_project__'

// The plugin backend runs the core's fenced DELETE /api/sessions/{id} (the session.delete RPC is not served by
// the session authority); the core refuses a live chat.
export async function deleteChat(sessionId, profile) {
  return CTX.rest('/delete-session', { method: 'POST', body: withProfile({ session_id: sessionId }, profile) })
}

function ProjectChatRow({ session, stem, current, lang, now, profile }) {
  const title = session.title || session.preview || t(lang, 'projUntitled')
  const [hover, setHover] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const remove = async e => {
    e.stopPropagation()
    if (!confirming) { setConfirming(true); return }
    setBusy(true)
    try {
      await deleteChat(session.id, profile)
      sdk.queryClient?.invalidateQueries?.({ queryKey: PQK })
    } catch (err) {
      host.notify?.({ kind: 'error', message: t(lang, 'projDeleteFailed'), detail: extractError(err, lang) })
      setBusy(false); setConfirming(false)
    }
  }
  const stop = e => e.stopPropagation()
  const showDelete = hover || confirming
  const delBtn = showDelete ? h('span', { style: { flex: 'none', display: 'inline-flex', gap: 4 }, onClick: stop, onKeyDown: stop },
    confirming && !busy ? h('button', { type: 'button', 'data-sb-delete-cancel': '', style: { ...projBtn, padding: '0 6px' }, onClick: e => { e.stopPropagation(); setConfirming(false) } }, t(lang, 'projCancel')) : null,
    h('button', {
      type: 'button', 'data-sb-delete-chat': session.id, disabled: busy, title: t(lang, 'projDelete'), 'aria-label': t(lang, 'projDelete'), onClick: remove,
      style: { ...projBtn, padding: '0 6px', color: confirming ? 'var(--ui-red)' : 'var(--ui-text-tertiary)', borderColor: confirming ? 'var(--ui-red)' : undefined }
    }, busy ? t(lang, 'projDeleting') : confirming ? t(lang, 'projDeleteYes') : '🗑')) : null
  const tokens = (session.input_tokens || 0) + (session.output_tokens || 0)
  const open = () => host.openSession(session.id).catch?.(e => host.notify?.({ kind: 'error', message: extractError(e, lang) }))
  const Dot = sdk.SessionStatusDot
  const lead = typeof Dot === 'function'
    ? h(Dot, { storedSessionId: session.id, session, branchStem: stem })
    : h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 4, ...projMuted } },
      stem ? h('span', { style: { fontSize: 11 } }, stem.trim()) : null,
      h('span', { style: { width: 6, height: 6, borderRadius: 3, background: current ? 'var(--ui-green)' : 'currentColor' } }))
  return h('div', {
    role: 'button', tabIndex: 0, 'data-session': session.id, 'data-current': current ? 'true' : undefined,
    'aria-current': current ? 'true' : undefined, onClick: open, title,
    onMouseEnter: () => setHover(true), onMouseLeave: () => { setHover(false); setConfirming(false) },
    onFocus: () => setHover(true),
    // Only the row itself: Enter on the inner badge button must not also open the chat.
    onKeyDown: e => {
      if (e.target !== e.currentTarget) return
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open() }
    },
    style: {
      display: 'flex', alignItems: 'center', gap: 6, height: 28, padding: `0 8px 0 ${stem ? 18 : 8}px`, margin: '0 6px',
      borderRadius: 6, cursor: 'pointer', fontSize: 13,
      background: current ? 'color-mix(in srgb, var(--ui-text-primary) 8%, transparent)' : undefined
    }
  },
  h('span', { style: { flex: 'none', display: 'inline-flex', alignItems: 'center' } }, lead),
  h(RowTopic, { sessionId: session.id }),
  h('span', { style: { flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--ui-text-primary)' } }, title),
  h('span', { style: { flex: 'none' } }, h(RowBadge, { sessionId: session.id })),
  confirming ? null : h('span', { style: { flex: 'none', fontSize: 11.5, whiteSpace: 'nowrap', ...projMuted } }, `${fmtTokens(tokens)} · ${relTime(recencyOf(session), now, lang)}`),
  delBtn)
}


const PROJ_ROOT = '~/Projeler'
const projDefaultPath = name => `${PROJ_ROOT}/${name.trim().replace(/[\\/]+/g, '-')}`

const projBtn = {
  fontSize: 11.5, padding: '2px 8px', borderRadius: 6, cursor: 'pointer', whiteSpace: 'nowrap',
  border: '1px solid var(--ui-border, color-mix(in srgb, var(--ui-text-primary) 14%, transparent))',
  background: 'transparent', color: 'var(--ui-text-primary)'
}
const projInput = { ...projBtn, cursor: 'text', fontSize: 12.5, padding: '4px 8px', width: '100%', boxSizing: 'border-box' }

// Inline "New project": the core create dialog is not reachable from plugins, nor is a native folder picker.
// The plugin backend creates the folder (inside $HOME only), then projects.create registers the project.
function NewProjectForm({ lang, profile, onDone, onCancel }) {
  const [name, setName] = useState('')
  const [path, setPath] = useState('')
  const [pathEdited, setPathEdited] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const shownPath = pathEdited ? path : (name.trim() ? projDefaultPath(name) : '')
  const submit = async () => {
    if (!name.trim() || !shownPath.trim() || busy) return
    setBusy(true); setError(null)
    try {
      const folder = await CTX.rest('/project-folder', { method: 'POST', body: { path: shownPath.trim() } })
      const res = await host.request('projects.create', withProfile({ name: name.trim(), folders: [folder.path], primary_path: folder.path }, profile))
      onDone(res?.project?.id || null, res?.project?.name || name.trim())
    } catch (e) {
      setError(extractError(e, lang))
      setBusy(false)
    }
  }
  const field = (label, props) => h('label', { style: { display: 'grid', gap: 3, fontSize: 11.5, ...projMuted } }, label, h('input', { style: projInput, ...props }))
  return h('form', {
    onSubmit: e => { e.preventDefault(); submit() },
    style: { display: 'grid', gap: 8, margin: '2px 12px 8px', padding: 10, borderRadius: 8, border: '1px solid var(--ui-border, color-mix(in srgb, var(--ui-text-primary) 12%, transparent))' }
  },
  field(t(lang, 'projName'), { 'data-sb-project-name': '', value: name, autoFocus: true, onInput: e => setName(e.target.value), onChange: e => setName(e.target.value) }),
  field(t(lang, 'projPath'), {
    'data-sb-project-path': '', value: shownPath, placeholder: `${PROJ_ROOT}/…`,
    onInput: e => { setPathEdited(true); setPath(e.target.value) }, onChange: e => { setPathEdited(true); setPath(e.target.value) }
  }),
  error ? h('div', { style: { fontSize: 11.5, color: 'var(--ui-red)' } }, error) : null,
  h('div', { style: { display: 'flex', gap: 6, justifyContent: 'flex-end' } },
    h('button', { type: 'button', 'data-sb-project-cancel': '', style: projBtn, onClick: onCancel }, t(lang, 'projCancel')),
    h('button', { type: 'submit', 'data-sb-project-create': '', disabled: busy || !name.trim() || !shownPath.trim(), style: { ...projBtn, opacity: busy || !name.trim() ? 0.5 : 1 } },
      t(lang, busy ? 'projCreating' : 'projCreate'))))
}

// `projectId` = a project tab; without it the base pane, which always shows Home. `sessionId` overrides the
// focused session and `now` the clock (tests / preview).
export function ProjectChatsPane({ sessionId, now, projectId } = {}) {
  const focused = useFocusedSessionId()
  const sid = sessionId === undefined ? focused : sessionId
  const settings = useSettingsQuery()
  const lang = useLang(settings.data?.settings, settings.data?.system_language)
  const profile = useProfile()
  const list = useProjectList(profile)
  const projects = (list.data?.projects || []).filter(p => p && !p.archived && p.id !== HOME_ID)
  const activeId = list.data ? (list.data.active_id ?? null) : undefined
  const inWindow = !projectId ? windowProjectId() : null // this window was opened for a project / Home
  const pid = projectId || inWindow || HOME_ID
  const isBase = pid === HOME_ID // shows Home
  const project = isBase ? null : projects.find(p => p.id === pid) || null
  const gone = !isBase && !!list.data && !project
  const rowsQ = useProjectSessions(gone ? null : pid, profile)
  const rows = useMemo(() => flattenProjectSessions(rowsQ.data?.project), [rowsQ.data])
  const [creating, setCreating] = useState(false)
  // session.new opens in the sidebar's project; the durable active id is the last project entered there.
  // Home = no active project (activeId null).
  // A project window was opened entered in its project, so its new chats land there.
  const canNewChat = !gone && activeId !== undefined && (projectId ? pid === activeId : inWindow ? true : activeId === null) && typeof CTX?.runAction === 'function'
  const newChat = () => { if (canNewChat) CTX.runAction('session.new') }
  const created = (id, name) => {
    setCreating(false)
    if (id) openProjectTab(id, name)
    sdk.queryClient?.invalidateQueries?.({ queryKey: PQK })
  }
  // Re-render every 30 s so relative times advance on identical refetches.
  const [, setTick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setTick(n => n + 1), 30000)
    return () => clearInterval(id)
  }, [])
  const clock = now ?? Date.now()
  const note = (text, extra = {}) => h('div', { style: { padding: '8px 12px', fontSize: 12.5, ...projMuted, ...extra } }, text)
  const nameOf = p => p.name || p.label || p.slug || p.id
  const selectStyle = {
    fontSize: 12, padding: '1px 4px', borderRadius: 6, maxWidth: 150, cursor: 'pointer',
    border: '1px solid var(--ui-border, color-mix(in srgb, var(--ui-text-primary) 14%, transparent))',
    background: 'transparent', color: 'var(--ui-text-primary)'
  }
  const projSelect = (attr, label, title, open, withHome = false) => h('select', {
    [attr]: '', value: '', title, 'aria-label': label,
    onChange: e => {
      if (withHome && e.target.value === HOME_ID) return open({ id: HOME_ID })
      const p = projects.find(x => x.id === e.target.value)
      if (p) open(p)
    },
    style: selectStyle
  }, h('option', { key: '', value: '' }, label),
  withHome ? h('option', { key: HOME_ID, value: HOME_ID }, `⌂ ${t(lang, 'projHome')}`) : null,
  ...projects.map(p => h('option', { key: p.id, value: p.id }, nameOf(p))))
  const pickers = !projectId && list.data ? h(Fragment, null,
    canOpenProjectWindow() ? projSelect('data-sb-project-window', t(lang, 'projOpenWindow'), t(lang, 'projOpenWindowHint'), p => openProjectWindow(p.id, { lang }), true) : null,
    projSelect('data-sb-project-picker', t(lang, 'projOpenTab'), t(lang, 'projPick'), p => openProjectTab(p.id, nameOf(p)))) : null
  const titleText = isBase ? `⌂ ${t(lang, 'projHome')}` : (project ? nameOf(project) : String(pid))
  const header = h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px 6px', fontSize: 12, flexWrap: 'wrap', ...projMuted } },
    h('span', { title: isBase ? `${t(lang, 'projHomeHint')}. ${t(lang, 'projFollowHint')}` : undefined, style: { fontWeight: 600, fontSize: 12.5, color: 'var(--ui-text-primary)' } }, titleText), pickers,
    h('span', { style: { marginLeft: 'auto', display: 'flex', gap: 4 } },
      list.data && !gone ? h('button', {
        type: 'button', 'data-sb-new-chat': '', disabled: !canNewChat, onClick: newChat,
        title: canNewChat ? t(lang, 'projNewChatHint') : t(lang, 'projNewChatBlocked'),
        style: { ...projBtn, opacity: canNewChat ? 1 : 0.45, cursor: canNewChat ? 'pointer' : 'not-allowed' }
      }, `+ ${t(lang, 'projNewChat')}`) : null,
      !projectId ? h('button', { type: 'button', 'data-sb-new-project': '', onClick: () => setCreating(v => !v), style: projBtn, 'aria-expanded': creating ? 'true' : 'false' }, `+ ${t(lang, 'projNewProject')}`) : null))
  const form = creating ? h(NewProjectForm, { lang, profile, onDone: created, onCancel: () => setCreating(false) }) : null
  let body
  if (list.isError && !list.data) body = note(extractError(list.error, lang))
  else if (!list.data) body = note(t(lang, 'loading'))
  else if (gone) body = note(t(lang, 'projGone'))
  else if (rowsQ.isError && !rowsQ.data) body = note(extractError(rowsQ.error, lang))
  else if (!rowsQ.data) body = note(t(lang, 'loading'))
  else {
    const isCurrent = s => !!sid && (s.id === sid || s._lineage_root_id === sid || (s._lineage_ids || []).includes(sid))
    body = h(Fragment, null,
      rowsQ.isError ? note(extractError(rowsQ.error, lang), { fontSize: 11, padding: '0 12px 4px' }) : null,
      rows.length ? null : note(t(lang, 'projEmpty')),
      ...rows.map(({ session, stem }) => h(ProjectChatRow, { key: session.id, session, stem, current: isCurrent(session), lang, now: clock, profile })))
  }
  return withLang(lang, h('div', { style: { height: '100%', width: '100%', minWidth: 0, overflowY: 'auto', overflowX: 'hidden', paddingBottom: 8 } }, header, form, body))
}

export default {
  id: PLUGIN_ID,
  name: 'Session Board',
  register(ctx) {
    CTX = ctx
    // Project tabs belong to the previous context (restart / reload): start with Home alone.
    projectTabs.clear()
    openWindows.clear()
    // Must run before anything else reads/writes the scope; the core already read it at boot.
    consumeWindowHandoff()
    const stopPresence = startWindowPresence()
    ctx.onDispose(stopPresence)
    // Palette label: app locale first; refined once the backend reports the setting + system language, and
    // re-registered whenever those change (a page or badge reports them) or the app locale changes.
    let pref, system, shown = null, disposePalette = null
    const applyPalette = () => {
      const lang = resolveLang(pref, system, appLocaleNow())
      if (lang === shown) return
      try { disposePalette?.() } catch { /* already gone */ }
      shown = lang
      disposePalette = ctx.register({
        id: 'open', area: sdk.PALETTE_AREA,
        data: {
          id: 'session-board.open', label: t(lang, 'paletteLabel'),
          keywords: ['kanban', 'board', 'session', 'oturum', 'pano'], run: () => host.navigate(ROUTE)
        }
      })
    }
    syncPalette = (p, s) => { pref = p; system = s; if (CTX === ctx) applyPalette() }
    ctx.registerMany([
      { id: 'page', area: sdk.ROUTES_AREA, data: { path: ROUTE }, render: () => jsx(BoardPage, {}) },
      { id: 'nav', area: sdk.SIDEBAR_NAV_AREA, data: { path: ROUTE, label: t('en', 'navLabel'), codicon: 'project' } }
    ])
    applyPalette()
    try { ctx.i18n?.onLocaleChange?.(() => { if (CTX === ctx) applyPalette() }) } catch { /* older host */ }
    Promise.resolve()
      .then(() => ctx.rest('/settings'))
      .then(res => {
        if (res && typeof res === 'object' && CTX === ctx) {
          noteBackend(res)
          syncPalette(res.settings?.language, res.system_language)
        }
      })
      .catch(() => { /* backend not loaded yet: keep the app-locale label */ })
    if (sdk.SESSION_ROW_AREAS) {
      ctx.register({ id: 'row-badge', area: sdk.SESSION_ROW_AREAS.trailing, data: { render: ({ sessionId }) => jsx(RowBadge, { sessionId }) } })
      ctx.register({ id: 'row-topic', area: sdk.SESSION_ROW_AREAS.leading, data: { render: ({ sessionId }) => jsx(RowTopic, { sessionId }) } })
    }
    ctx.registerSettingsPage?.({ id: 'settings', title: 'Session Board', icon: 'project', render: () => jsx(SettingsPage, {}) })
    // Right panel tab beside the built-in Files pane (stacked into its zone).
    ctx.register({
      id: 'files', area: sdk.PANES_AREA || 'panes', title: t(resolveLang(pref, system, appLocaleNow()), 'filesTab'),
      data: {
        placement: 'right', collapsible: true, dock: { pane: 'files', pos: 'center' },
        tabTitle: () => jsx(FilesTabTitle, {}),
        tabTitleText: () => t(resolveLang(pref, system, appLocaleNow()), 'filesTab')
      },
      render: () => jsx(SessionFilesPane, {})
    })
    // Background processes tab, stacked into the same zone.
    ctx.register({
      id: 'processes', area: sdk.PANES_AREA || 'panes', title: t(resolveLang(pref, system, appLocaleNow()), 'procsTab'),
      data: {
        placement: 'right', collapsible: true, dock: { pane: 'files', pos: 'center' },
        tabTitle: () => jsx(ProcessesTabTitle, {}),
        tabTitleText: () => t(resolveLang(pref, system, appLocaleNow()), 'procsTab')
      },
      render: () => jsx(ProcessesPane, {})
    })

    // Only one project's chats, under the Files zone (so the core sidebar can be hidden).
    ctx.register({
      id: 'project-chats', area: sdk.PANES_AREA || 'panes', title: t(resolveLang(pref, system, appLocaleNow()), 'projTab'),
      data: {
        placement: 'right', collapsible: true, dock: { pane: 'files', pos: 'bottom' },
        tabTitle: () => jsx(ProjectChatsTabTitle, {}),
        tabTitleText: () => t(resolveLang(pref, system, appLocaleNow()), 'projTab')
      },
      render: () => jsx(ProjectChatsPane, {})
    })

    let pending = null
    const bump = () => {
      if (pending) return
      pending = ctx.setTimeout(() => { pending = null; invalidate() }, 400)
    }
    ctx.onEvent(`plugin.${PLUGIN_ID}.card.changed`, bump)
    // Project chats: refetch the (heavy) project rows when sessions or projects change, throttled.
    let projPending = null
    const bumpProjects = () => {
      if (projPending) return
      projPending = ctx.setTimeout(() => { projPending = null; sdk.queryClient?.invalidateQueries?.({ queryKey: PQK }) }, PROJ_EVENT_THROTTLE_MS)
    }
    ctx.onEvent('sessions.changed', bumpProjects)
    ctx.onEvent('projects.changed', bumpProjects)
    ctx.onDispose(() => { CTX = null; syncPalette = () => {}; projectTabs.clear() })
  }
}
