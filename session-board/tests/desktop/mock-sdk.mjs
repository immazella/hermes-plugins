// Sahte @hermes/plugin-sdk — yalnızca session-board'un kullandığı yüzey. Gerçek React Query kullanır.
import { QueryClient, useQuery as rqUseQuery } from '@tanstack/react-query'
import { jsx } from 'react/jsx-runtime'

export const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
export const useQuery = opts => rqUseQuery(opts, queryClient)

export const calls = { request: [], openSession: [], navigate: [], notify: [] }
export const host = {
  request: async (method, params) => {
    calls.request.push([method, params])
    return { sessions: [] }
  },
  openSession: async id => { calls.openSession.push(id) },
  navigate: p => { calls.navigate.push(p) },
  notify: n => { calls.notify.push(n) },
  state: {}
}

export const ROUTES_AREA = 'routes'
export const SIDEBAR_NAV_AREA = 'sidebar.nav'
export const PALETTE_AREA = 'palette'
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
export const SegmentedControl = ({ value }) => jsx('span', { children: value })
