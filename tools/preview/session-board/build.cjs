const path = require('path')
const os = require('os')
const agent = process.env.HERMES_AGENT_ROOT || path.join(process.env.HOME, '.hermes/hermes-agent')
const esbuild = require(path.join(agent, 'node_modules/esbuild'))
// incele.js eklentiyi 'sb-plugin' ile içe aktarır: varsayılan canlı kopya, SB_PLUGIN ile değiştirilebilir
// (ör. SB_PLUGIN=../../../session-board/desktop/plugin.js depo kopyası için).
const sbPlugin = path.resolve(__dirname, process.env.SB_PLUGIN || path.join(os.homedir(), '.hermes/plugins/session-board/desktop/plugin.js'))
const common = {
  bundle: true, format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"development"' },
  alias: { '@hermes/plugin-sdk': path.join(__dirname, 'mock-sdk.js'), 'sb-plugin': sbPlugin },
  nodePaths: [path.join(agent, 'node_modules')], logLevel: 'warning'
}
Promise.all([
  esbuild.build({ ...common, entryPoints: [path.join(__dirname, 'main.js')], outfile: path.join(__dirname, 'bundle.js') }),
  esbuild.build({ ...common, entryPoints: [path.join(__dirname, 'incele.js')], outfile: path.join(__dirname, 'incele.bundle.js') }),
  esbuild.build({ ...common, entryPoints: [path.join(__dirname, 'ipucu.js')], outfile: path.join(__dirname, 'ipucu.bundle.js') })
]).then(() => console.log('built', path.relative(process.cwd(), sbPlugin))).catch(e => { console.error(e.message); process.exit(1) })
