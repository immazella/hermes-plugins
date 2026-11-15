// Mock @hermes/plugin-sdk for the browser preview (demo data). NOT the live app.
// URL parameter ?locale=en|tr… is the app locale returned by useI18n() (default 'en').
// The system language (?system=en|tr|none) is answered by the mock backend in main.js (meta.system_lang, GET /locale).
import { QueryClient, useQuery as rqUseQuery } from '@tanstack/react-query'
import {
  IconShieldLock, IconActivity, IconLock, IconFileText, IconDownload, IconRefresh,
  IconAlertTriangle, IconCircleCheck, IconFolderOpen, IconAdjustmentsHorizontal
} from '@tabler/icons-react'

export const LOCALE = new URLSearchParams(globalThis.location?.search || '').get('locale') || 'en'
export const useI18n = () => ({ locale: LOCALE })
export const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
export const useQuery = opts => rqUseQuery(opts, queryClient)
export const icons = {
  ShieldLock: IconShieldLock, Activity: IconActivity, Lock: IconLock, FileText: IconFileText, Download: IconDownload,
  RefreshCw: IconRefresh, AlertTriangle: IconAlertTriangle, CheckCircle2: IconCircleCheck, FolderOpen: IconFolderOpen,
  SlidersHorizontal: IconAdjustmentsHorizontal
}
export const useValue = v => (v && typeof v.get === 'function' ? v.get() : v)
export const gatewayActivationEpoch = () => 1
export const useGatewayActivationEpoch = () => 1
export const host = { state: { profile: 'work', focusedSessionProfile: 'work' }, api: {}, notify: () => {} }
export const ROUTES_AREA = 'routes'
export const SIDEBAR_NAV_AREA = 'sidebar.nav'
export const PALETTE_AREA = 'palette'
