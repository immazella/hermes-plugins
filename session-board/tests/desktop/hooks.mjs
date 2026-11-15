// Node yükleyici kancası: masaüstü eklentisinin içe aktarmalarını testte çözer.
// '@hermes/plugin-sdk' → sahte SDK; react / react-dom / @tanstack/react-query → hermes-agent node_modules.
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import os from 'node:os'

const agentDir = process.env.HERMES_AGENT_DIR || path.join(os.homedir(), '.hermes', 'hermes-agent')
const req = createRequire(path.join(agentDir, 'package.json'))
const MOCK = new URL('./mock-sdk.mjs', import.meta.url).href
const MAPPED = new Set(['react', 'react/jsx-runtime', 'react-dom/server', '@tanstack/react-query'])

export async function resolve(specifier, context, next) {
  if (specifier === '@hermes/plugin-sdk') return { url: MOCK, shortCircuit: true }
  if (MAPPED.has(specifier)) return { url: pathToFileURL(req.resolve(specifier)).href, shortCircuit: true }
  return next(specifier, context)
}
