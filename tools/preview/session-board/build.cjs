// Builds the session-board preview bundles (main / review-badge / badge-panel / session-files / session-processes) with esbuild from a hermes-agent checkout.
// Usage: node tools/preview/session-board/build.cjs
// The pages import the plugin as 'sb-plugin': by default the monorepo copy (session-board/desktop/plugin.js);
// SB_PLUGIN overrides it (relative to this folder or absolute), e.g. the live copy under ~/.hermes/plugins.
const path = require('path')
const agent = process.env.HERMES_AGENT_ROOT || path.join(process.env.HOME, '.hermes/hermes-agent')
const esbuild = require(path.join(agent, 'node_modules/esbuild'))
const sbPlugin = path.resolve(__dirname, process.env.SB_PLUGIN || '../../../session-board/desktop/plugin.js')
const common = {
  bundle: true, format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"development"' },
  alias: { '@hermes/plugin-sdk': path.join(__dirname, 'mock-sdk.js'), 'sb-plugin': sbPlugin },
  nodePaths: [path.join(agent, 'node_modules'), ...(process.env.SB_EXTRA_NODE_PATHS ? process.env.SB_EXTRA_NODE_PATHS.split(path.delimiter) : [])], logLevel: 'warning'
}
Promise.all([
  esbuild.build({ ...common, entryPoints: [path.join(__dirname, 'main.js')], outfile: path.join(__dirname, 'bundle.js') }),
  esbuild.build({ ...common, entryPoints: [path.join(__dirname, 'review-badge.js')], outfile: path.join(__dirname, 'review-badge.bundle.js') }),
  esbuild.build({ ...common, entryPoints: [path.join(__dirname, 'badge-panel.js')], outfile: path.join(__dirname, 'badge-panel.bundle.js') }),
  esbuild.build({ ...common, entryPoints: [path.join(__dirname, 'session-files.js')], outfile: path.join(__dirname, 'session-files.bundle.js') }),
  esbuild.build({ ...common, entryPoints: [path.join(__dirname, 'session-processes.js')], outfile: path.join(__dirname, 'session-processes.bundle.js') }),
  esbuild.build({ ...common, entryPoints: [path.join(__dirname, 'project-chats.js')], outfile: path.join(__dirname, 'project-chats.bundle.js') })
]).then(() => console.log('built', path.relative(process.cwd(), sbPlugin))).catch(e => { console.error(e.message); process.exit(1) })
