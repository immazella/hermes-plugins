const path = require('path')
const agent = process.env.HERMES_AGENT_ROOT || path.join(process.env.HOME, '.hermes/hermes-agent')
const esbuild = require(path.join(agent, 'node_modules/esbuild'))
esbuild.build({
  entryPoints: [path.join(__dirname, 'main.js')], bundle: true, outfile: path.join(__dirname, 'bundle.js'),
  format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"development"' },
  alias: { '@hermes/plugin-sdk': path.join(__dirname, 'mock-sdk.js') },
  nodePaths: [path.join(agent, 'node_modules')], logLevel: 'warning'
}).then(() => console.log('built')).catch(e => { console.error(e.message); process.exit(1) })
