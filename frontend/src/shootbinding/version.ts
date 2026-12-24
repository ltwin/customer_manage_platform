import { demoPage } from '../shootdemo/entry.ts'

// The preparation desk is shared with V11. Keep drafts and experiments isolated.
export const bindingDemo = typeof location !== 'undefined' && demoPage(location.pathname) === 'v12'
export const version = bindingDemo ? 'v12' : 'v11'
export const badge = bindingDemo ? 'V12' : 'V11.1'
