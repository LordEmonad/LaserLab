// Pin the service contract to OpenCode 2.4.3. Only the ephemeral gateway
// token is passed to OpenCode. The provider credential stays in LaserLab.
export function openCodeConfig(
  baseURL: string,
  apiKey: string,
  depth: number,
  allowEdits: boolean,
  bridge?: { url: string; headers: Record<string, string> },
) {
  if (bridge && !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/mcp$/.test(bridge.url))
    throw new Error('LaserLab requires a private loopback MCP server.')
  const actions = [
    ...(bridge ? [] : ['read', 'glob', 'grep', ...(allowEdits ? ['edit'] : [])]),
    ...(depth > 1 ? ['subagent'] : []),
  ]
  const deny = (action: string) => ({ action, resource: '*', effect: 'deny' })
  const allow = (action: string, resource = '*') => ({ action, resource, effect: 'allow' })
  return {
    model: 'fortytwo/laser-blue',
    update: 'disable',
    share: 'disabled',
    snapshots: false,
    automations: false,
    warming: false,
    lsp: false,
    formatter: false,
    compaction: { auto: false, background: false },
    mcp: bridge
      ? {
          servers: {
            laserlab: {
              type: 'remote',
              url: bridge.url,
              headers: bridge.headers,
              oauth: false,
              protocol: 'legacy',
              codemode: false,
              // Allow the full 600-second command window plus registration and cleanup.
              timeout: { startup: 5000, catalog: 5000, execution: 630000 },
            },
          },
        }
      : {},
    skills: [],
    instructions: [],
    plugins: [
      '-opencode.tool.*',
      '-opencode.tools',
      '-opencode.tools.*',
      '-opencode.browser',
      '-opencode.config.instruction',
      '-opencode.config.skill',
      ...(bridge ? [] : ['-opencode.config.mcp']),
      '-opencode.mcp.*',
      '-opencode.home-memory',
      '-opencode.vcs.git',
      '-opencode.provider.dynamic',
      '-opencode.provider.ollama',
      '-opencode.provider.lmstudio',
      '-opencode.provider.vllm',
      '-opencode.wellknown',
      '-opencode.vcs.hg',
      '-opencode.config.reference',
      '-opencode.websearch.*',
      ...actions.map((a) => 'opencode.tool.' + a),
      ...(!bridge && allowEdits ? ['opencode.tool.write'] : []),
    ],
    agents: { title: { disabled: true }, summary: { disabled: true } },
    permissions: [
      deny('*'),
      ...(bridge ? [allow('laserlab_*')] : []),
      ...actions.map((action) => allow(action)),
    ],
    policies: [
      ...[
        'provider.use',
        'integration.use',
        'integration.connect',
        'plugin.use',
        'skill.use',
        'websearch.use',
        'mcp.use',
        'tool.use',
      ].map(deny),
      allow('provider.use', 'fortytwo'),
      allow('integration.use', 'fortytwo'),
      ...(bridge ? [allow('mcp.use', 'laserlab'), allow('tool.use', 'laserlab_*:*')] : []),
      ...actions.map((action) => allow('tool.use', action + ':*')),
    ],
    providers: {
      fortytwo: {
        name: 'Fortytwo',
        package: '@ai-sdk/openai-compatible',
        settings: { baseURL, apiKey },
        models: {
          'laser-blue': {
            name: 'Laser Blue',
            capabilities: { tools: true },
            limit: { context: 1048576, output: 393216 },
          },
        },
      },
    },
    experimental: {
      subagent_depth: Math.max(0, depth - 1),
      home_memory: false,
      project_overlay: false,
      machines: false,
      full_codemode: false,
      codemode_agents: false,
      opencode_api: false,
      mcp_skills: false,
    },
  }
}
