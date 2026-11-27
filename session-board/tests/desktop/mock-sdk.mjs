// Fake @hermes/plugin-sdk — only the surface session-board uses. Uses the real React Query.
import { QueryClient, useQuery as rqUseQuery } from '@tanstack/react-query'
import { jsx } from 'react/jsx-runtime'

export const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
export const useQuery = opts => rqUseQuery(opts, queryClient)

export const calls = { request: [], openSession: [], navigate: [], notify: [], undismissPane: [], revealPane: [] }
export const host = {
  request: async (method, params) => {
    calls.request.push([method, params])
    return { sessions: [] }
  },
  openSession: async id => { calls.openSession.push(id) },
  navigate: p => { calls.navigate.push(p) },
  notify: n => { calls.notify.push(n) },
  undismissPane: id => { calls.undismissPane.push(id) },
  revealPane: id => { calls.revealPane.push(id) },
  state: { focusedStoredSessionId: { get: () => null, listen: () => () => {} } }
}

// App locale as the host's useI18n() reports it; tests switch it with setLocale().
let appLocale = 'en-US'
export const setLocale = locale => { appLocale = locale }
export const useI18n = () => ({ locale: appLocale })

export const ROUTES_AREA = 'routes'
export const SIDEBAR_NAV_AREA = 'sidebar.nav'
export const PALETTE_AREA = 'palette'
export const PANES_AREA = 'panes'
export const useValue = atom => atom.get()
export const SESSION_ROW_AREAS = { leading: 'sessionRow.leading', trailing: 'sessionRow.trailing' }

const pass = tag => ({ children, asChild, ...props }) => jsx(tag, { 'data-mock': tag, children })
export const Popover = ({ children }) => jsx('span', { 'data-mock': 'popover', children })
export const PopoverTrigger = ({ children }) => children
export const PopoverContent = () => null
export const Tip = ({ children }) => children
export const SearchField = ({ value, placeholder }) => jsx('input', { value, placeholder, readOnly: true })
export const Select = pass('span')
export const SelectTrigger = pass('span')
export const SelectValue = () => null
export const SelectContent = pass('span')
export const SelectItem = pass('span')
export const Button = ({ children, onClick }) => jsx('button', { onClick, children })
// Renders the option labels too, so tests can check the translated choices.
export const SegmentedControl = ({ value, options = [] }) => jsx('span', {
  'data-value': value,
  children: options.map(o => jsx('span', { 'data-active': o.id === value ? 'true' : undefined, children: o.label }, o.id))
})
