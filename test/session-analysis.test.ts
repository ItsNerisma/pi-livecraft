import assert from 'node:assert/strict'
import test from 'node:test'
import {
  analyzeSession,
  buildSessionAnalysisPrompt,
} from '../src/features/session-analysis/session-analysis.ts'
import {
  commandStatusLabel,
  compareRequestReviews,
  partialReviewSummary,
  requestOptionLabel,
} from '../src/features/session-analysis/session-review.ts'

const usage = (
  input: number,
  output: number,
  cacheRead: number,
  cacheWrite: number,
  cost: number,
) => ({
  input,
  output,
  cacheRead,
  cacheWrite,
  cost: { total: cost },
})

test('reconstruit les requêtes multi-appels et calcule les statistiques par réponse assistant', () => {
  const messages = [
    { role: 'user', timestamp: 100, content: 'Analyse le dépôt.' },
    {
      role: 'assistant',
      content: [{
        type: 'toolCall',
        id: 'call_1',
        name: 'read',
        arguments: { path: 'src/App.tsx' },
      }],
      usage: usage(100, 10, 1_000, 20, 0.01),
    },
    {
      role: 'toolResult',
      toolCallId: 'call_1',
      toolName: 'read',
      content: [{ type: 'text', text: 'contenu' }],
      isError: false,
    },
    {
      role: 'assistant',
      content: [{ type: 'text', text: 'Première réponse.' }],
      usage: usage(200, 20, 2_000, 30, 0.02),
    },
    { role: 'user', timestamp: 200, content: 'Continue.' },
    {
      role: 'assistant',
      content: [{ type: 'text', text: 'En cours.' }],
      usage: usage(300, 30, 3_000, 40, 0.03),
    },
  ]
  const analysis = analyzeSession(
    messages,
    {
      cost: 0.07,
      toolCalls: 1,
      tokens: { input: 600, output: 60, cacheRead: 6_000, cacheWrite: 90 },
      contextUsage: { percent: 42.5 },
    },
    true,
    { requestDurations: new Map([[100, 1_250]]) },
  )

  assert.equal(analysis.requests.length, 2)
  assert.deepEqual(
    analysis.requests.map(({ cost, modelCallCount, complete }) => ({
      cost,
      modelCallCount,
      complete,
    })),
    [
      { cost: 0.03, modelCallCount: 2, complete: true },
      { cost: 0.03, modelCallCount: 1, complete: false },
    ],
  )
  assert.equal(analysis.requests[0]?.durationMs, 1_250)
  assert.equal(analysis.toolCalls[0]?.turnMessageIndex, 1)
  assert.equal(analysis.averageTurnCost, 0.02)
  assert.equal(analysis.medianTurnCost, 0.02)
  assert.equal(analysis.turnCount, 3)
  assert.equal(analysis.averageToolCallsPerTurn, 1 / 3)
  assert.deepEqual(analysis.turns, [
    {
      messageIndex: 1,
      number: 1,
      cost: 0.01,
      usage: { cacheMiss: 100, cacheRead: 1_000, cacheWrite: 20, cost: 0.01, output: 10 },
      toolCallCount: 1,
    },
    {
      messageIndex: 3,
      number: 2,
      cost: 0.02,
      usage: { cacheMiss: 200, cacheRead: 2_000, cacheWrite: 30, cost: 0.02, output: 20 },
      toolCallCount: 0,
    },
    {
      messageIndex: 5,
      number: 3,
      cost: 0.03,
      usage: { cacheMiss: 300, cacheRead: 3_000, cacheWrite: 40, cost: 0.03, output: 30 },
      toolCallCount: 0,
    },
  ])
  assert.ok(Math.abs(analysis.unattributedCost - 0.01) < Number.EPSILON)
  assert.deepEqual(analysis.tokens, {
    cacheMiss: 600,
    cacheRead: 6_000,
    cacheWrite: 90,
    cost: 0.07,
    output: 60,
  })
  assert.equal(analysis.costAvailable, true)
  assert.equal(analysis.attributionAvailable, true)
  assert.equal(analysis.tokensAvailable, true)
  assert.equal(analysis.contextPercent, 42.5)
})

test('compte uniquement les erreurs explicites et déduplique la télémétrie live', () => {
  const messages = [
    { role: 'user', timestamp: 100, content: 'Lance les outils.' },
    {
      role: 'assistant',
      content: [
        { type: 'toolCall', id: 'call_failed', name: 'bash', arguments: { command: 'false' } },
        { type: 'toolCall', id: 'call_text', name: 'read', arguments: { path: 'missing' } },
      ],
      usage: usage(10, 5, 20, 0, 0.001),
    },
    {
      role: 'toolResult',
      toolCallId: 'call_failed',
      toolName: 'bash',
      content: [{ type: 'text', text: 'failed' }],
      isError: true,
    },
    {
      role: 'toolResult',
      toolCallId: 'call_text',
      toolName: 'read',
      content: [{ type: 'text', text: 'error in ordinary output' }],
      isError: false,
    },
  ]
  const analysis = analyzeSession(messages, null, false, {
    toolDurations: new Map([['call_failed', 250], ['call_live', 500]]),
    toolExecutions: [
      {
        id: 'call_failed',
        name: 'bash',
        args: { command: 'false' },
        status: 'running',
        result: { toolCallId: 'call_failed', toolName: 'bash', content: 'failed', isError: true },
      },
      { id: 'call_live', name: 'grep', args: { pattern: 'x' }, status: 'running' },
    ],
  })

  assert.equal(analysis.totalToolCalls, 3)
  assert.equal(analysis.failedToolCalls, 1)
  assert.deepEqual(analysis.toolCalls.map(({ id, pending }) => ({ id, pending })), [
    { id: 'call_failed', pending: false },
    { id: 'call_text', pending: false },
    { id: 'call_live', pending: true },
  ])
  assert.equal(analysis.toolCalls.find((call) => call.id === 'call_failed')?.durationMs, 250)
  assert.equal(analysis.toolCalls.find((call) => call.id === 'call_live')?.durationMs, 500)
})

test('cumule les volumes et durées par type d’outil', () => {
  const messages = [
    { role: 'user', content: 'Lis les fichiers.' },
    {
      role: 'assistant',
      content: [
        { type: 'toolCall', id: 'read_1', name: 'read', arguments: { path: 'a' } },
        { type: 'toolCall', id: 'read_2', name: 'read', arguments: { path: 'b' } },
      ],
      usage: usage(10, 5, 20, 0, 0.001),
    },
    {
      role: 'toolResult',
      toolCallId: 'read_1',
      toolName: 'read',
      content: [{ type: 'text', text: 'abc' }],
      isError: false,
    },
    {
      role: 'toolResult',
      toolCallId: 'read_2',
      toolName: 'read',
      content: [{ type: 'text', text: 'hello' }],
      isError: true,
    },
  ]
  const analysis = analyzeSession(messages, null, false, {
    toolDurations: new Map([['read_1', 100], ['read_2', 250]]),
  })

  assert.deepEqual(analysis.tools, [{
    name: 'read',
    count: 2,
    failed: 1,
    inputLength: 24,
    outputLength: 8,
    durationMs: 350,
    measuredDurationCount: 2,
  }])
})

test('rattache une exécution live orpheline à une requête navigable de secours', () => {
  const analysis = analyzeSession([], null, true, {
    toolExecutions: [{ id: 'call_live', name: 'read', args: {}, status: 'running' }],
  })

  assert.equal(analysis.requests[0]?.messageIndex, -1)
  assert.equal(analysis.requests[0]?.complete, false)
  assert.equal(analysis.costAvailable, false)
  assert.equal(analysis.attributionAvailable, false)
  assert.equal(analysis.turnCount, 0)
  assert.equal(analysis.averageToolCallsPerTurn, 0)
  assert.equal(analysis.tokensAvailable, false)
  assert.equal(analysis.toolCalls[0]?.requestMessageIndex, -1)
})

test('prépare un prompt borné sans transmettre les sorties des outils', () => {
  const analysis = analyzeSession(
    [
      { role: 'user', content: 'Inspecte la session.' },
      {
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'call_1', name: 'read', arguments: { path: 'a' } }],
        usage: usage(100, 4, 900, 20, 0.02),
      },
      {
        role: 'toolResult',
        toolCallId: 'call_1',
        toolName: 'read',
        content: [{ type: 'text', text: 'secret tool output' }],
        isError: true,
      },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'Réponse finale.' }],
        usage: usage(50, 2, 450, 10, 0.04),
      },
    ],
    null,
    false,
  )

  const prompt = buildSessionAnalysisPrompt(analysis)

  assert.ok(prompt.length < 4_000)
  assert.match(prompt, /"cacheReadPercentOfInput":88\.2/)
  assert.match(prompt, /"topTurnPercentOfVisibleTurnCost":66\.7/)
  assert.match(prompt, /"costliestTurns":\[\{"turn":2,"cost":0\.04/)
  assert.match(prompt, /"turn":1,"name":"read"/)
  assert.match(prompt, /"tools":\["read"\]/)
  assert.match(prompt, /"observedFailurePercent":100/)
  assert.match(prompt, /\*\*Turns clés\*\*/)
  assert.match(prompt, /"failed":true/)
  assert.doesNotMatch(prompt, /costlyRequests|topRequest/)
  assert.doesNotMatch(prompt, /Inspecte la session/)
  assert.doesNotMatch(prompt, /secret tool output/)
})

test('résume les checkpoints observés par demande sans inventer de résultat de test', () => {
  const result = (id: string, name: string, isError = false, details?: unknown) => ({
    role: 'toolResult',
    toolCallId: id,
    toolName: name,
    content: [{ type: 'text', text: isError ? 'error output' : 'ok' }],
    isError,
    ...(details === undefined ? {} : { details }),
  })
  const messages = [
    { role: 'user', timestamp: 100, content: 'Corrige le module.' },
    {
      role: 'assistant',
      content: [
        { type: 'toolCall', id: 'read_1', name: 'read', arguments: { path: 'src/a.ts' } },
        {
          type: 'toolCall',
          id: 'edit_1',
          name: 'edit',
          arguments: { path: 'src/a.ts', edits: [{ oldText: 'a', newText: 'b' }] },
        },
        {
          type: 'toolCall',
          id: 'write_1',
          name: 'write',
          arguments: { path: 'src/b.ts', content: 'export const b = 1\n' },
        },
        {
          type: 'toolCall',
          id: 'edit_fail',
          name: 'edit',
          arguments: { path: 'src/c.ts', edits: [] },
        },
        {
          type: 'toolCall',
          id: 'bash_ok',
          name: 'bash',
          arguments: { command: 'npm run typecheck' },
        },
        { type: 'toolCall', id: 'bash_fail', name: 'bash', arguments: { command: 'npm test' } },
        { type: 'toolCall', id: 'read_fail', name: 'read', arguments: { path: 'src/missing.ts' } },
        { type: 'toolCall', id: 'grep_1', name: 'grep', arguments: { pattern: 'x' } },
      ],
      usage: usage(100, 10, 1_000, 20, 0.02),
    },
    result('read_1', 'read'),
    result('edit_1', 'edit', false, {
      diff: '@@ -1 +1 @@\n-export const a = 1\n+export const a = 2\n',
    }),
    result('write_1', 'write', false, { diff: '@@ -0,0 +1 @@\n+export const b = 1\n' }),
    result('edit_fail', 'edit', true),
    result('bash_ok', 'bash'),
    result('bash_fail', 'bash', true),
    result('read_fail', 'read', true),
    result('grep_1', 'grep'),
    { role: 'bashExecution', command: 'ls -la', output: 'a\nb', exitCode: 2 },
    { role: 'user', timestamp: 200, content: 'Vérifie le résultat.' },
    {
      role: 'assistant',
      content: [{ type: 'text', text: 'Fait.' }],
      usage: usage(50, 5, 500, 10, 0.01),
    },
  ]
  const analysis = analyzeSession(messages, null, false, {
    requestDurations: new Map([[100, 1_500]]),
  })
  const [first, second] = analysis.review.requests

  assert.equal(analysis.review.partial, false)
  assert.equal(partialReviewSummary(analysis.review), undefined)
  assert.equal(first?.number, 1)
  assert.equal(first?.costAvailable, true)
  assert.equal(first?.cost, 0.02)
  assert.equal(first?.durationMs, 1_500)
  assert.equal(first?.toolCallCount, 8)
  assert.equal(first?.failedToolCalls, 3)
  assert.deepEqual(first?.filesRead, [{
    path: 'src/a.ts',
    target: { kind: 'tool', id: 'read_1' },
    exactDiff: false,
  }])
  assert.deepEqual(first?.filesModified, [
    { path: 'src/a.ts', target: { kind: 'tool', id: 'edit_1' }, exactDiff: true },
    { path: 'src/b.ts', target: { kind: 'tool', id: 'write_1' }, exactDiff: true },
  ])
  assert.deepEqual(
    first?.commands.map(({ command, outcome, target }) => ({
      command,
      outcome,
      target,
    })),
    [
      {
        command: 'npm run typecheck',
        outcome: 'completed',
        target: { kind: 'tool', id: 'bash_ok' },
      },
      { command: 'npm test', outcome: 'failed', target: { kind: 'tool', id: 'bash_fail' } },
      {
        command: 'ls -la',
        outcome: 'failed',
        target: { kind: 'message', index: messages.findIndex((m) => m.role === 'bashExecution') },
      },
    ],
  )
  assert.deepEqual(first?.commands.map(commandStatusLabel), [
    'Completed',
    'Failed',
    'Failed · exit 2',
  ])
  assert.deepEqual(first?.failures, [
    { name: 'edit', label: 'src/c.ts', target: { kind: 'tool', id: 'edit_fail' } },
    { name: 'read', label: 'src/missing.ts', target: { kind: 'tool', id: 'read_fail' } },
  ])
  assert.equal(second?.costAvailable, true)
  assert.equal(second?.cost, 0.01)
  assert.equal(second?.durationMs, undefined)
  assert.deepEqual(second?.filesRead, [])
  assert.equal(requestOptionLabel(second!), '#2 · Vérifie le résultat.')
})

test('ne compte ni les appels en cours ni les échecs comme fichiers modifiés', () => {
  const analysis = analyzeSession(
    [
      { role: 'user', content: 'Lance les tests et corrige.' },
      {
        role: 'assistant',
        content: [
          { type: 'toolCall', id: 'read_pending', name: 'read', arguments: { path: 'src/a.ts' } },
          { type: 'toolCall', id: 'edit_pending', name: 'edit', arguments: { path: 'src/a.ts' } },
          {
            type: 'toolCall',
            id: 'test_pending',
            name: 'bash',
            arguments: { command: 'npm test' },
          },
          {
            type: 'toolCall',
            id: 'write_failed',
            name: 'write',
            arguments: { path: 'src/out.ts', content: 'x' },
          },
          { type: 'toolCall', id: 'bash_text', name: 'bash', arguments: { command: 'echo error' } },
        ],
      },
      {
        role: 'toolResult',
        toolCallId: 'write_failed',
        toolName: 'write',
        content: [{ type: 'text', text: 'permission denied' }],
        isError: true,
      },
      {
        role: 'toolResult',
        toolCallId: 'bash_text',
        toolName: 'bash',
        content: [{ type: 'text', text: 'test failed in ordinary output' }],
        isError: false,
      },
    ],
    null,
    true,
  )
  const [request] = analysis.review.requests

  assert.equal(request?.complete, false)
  assert.equal(request?.partial, false)
  assert.deepEqual(request?.filesRead, [])
  assert.deepEqual(request?.filesModified, [])
  assert.deepEqual(request?.commands.map(({ command, outcome }) => ({ command, outcome })), [
    { command: 'npm test', outcome: 'pending' },
    { command: 'echo error', outcome: 'completed' },
  ])
  assert.deepEqual(request?.commands.map(commandStatusLabel), ['In progress', 'Completed'])
  assert.deepEqual(request?.failures, [{
    name: 'write',
    label: 'src/out.ts',
    target: { kind: 'tool', id: 'write_failed' },
  }])
  assert.equal(analysis.review.partial, false)
})

test('ignore les commandes seulement mentionnées dans le texte assistant', () => {
  const analysis = analyzeSession(
    [
      { role: 'user', content: 'Lance npm test.' },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'J’ai lancé npm test et édité src/a.ts avec succès.' }],
        usage: usage(10, 5, 20, 0, 0.001),
      },
    ],
    null,
    false,
  )
  const [request] = analysis.review.requests

  assert.equal(request?.toolCallCount, 0)
  assert.deepEqual(request?.filesRead, [])
  assert.deepEqual(request?.filesModified, [])
  assert.deepEqual(request?.commands, [])
  assert.deepEqual(request?.failures, [])
})

test('signale un historique partiel et privilégie le diff exact quand il existe', () => {
  const messages = [
    { role: 'user', content: 'Ancienne demande.' },
    {
      role: 'assistant',
      content: [
        { type: 'toolCall', id: 'old_read', name: 'read', inputLength: 20 },
        { type: 'toolCall', id: 'old_edit', name: 'edit', inputLength: 40 },
        { type: 'toolCall', id: 'diff_edit', name: 'edit', arguments: { path: 'src/recent.ts' } },
        {
          type: 'toolCall',
          id: 'preview_edit',
          name: 'edit',
          arguments: { path: 'src/recent.ts' },
        },
      ],
      usage: usage(10, 5, 20, 0, 0.001),
    },
    {
      role: 'toolResult',
      toolCallId: 'old_read',
      toolName: 'read',
      isError: false,
      deferredOutputLength: 500,
    },
    {
      role: 'toolResult',
      toolCallId: 'old_edit',
      toolName: 'edit',
      isError: false,
      deferredOutputLength: 600,
    },
    {
      role: 'toolResult',
      toolCallId: 'diff_edit',
      toolName: 'edit',
      isError: false,
      content: [{ type: 'text', text: 'Edited' }],
      details: { diff: '@@ -1 +1 @@\n-old\n+new\n' },
    },
    {
      role: 'toolResult',
      toolCallId: 'preview_edit',
      toolName: 'edit',
      isError: false,
      deferredOutputLength: 900,
    },
    { role: 'bashExecution', timestamp: 1 },
  ]
  const analysis = analyzeSession(messages, { toolCalls: 6 }, false)
  const [request] = analysis.review.requests

  assert.equal(analysis.review.partial, true)
  assert.equal(analysis.review.unobservedToolCalls, 2)
  assert.equal(analysis.review.missingDetails, 3)
  assert.equal(analysis.review.deferredResults, 3)
  assert.equal(request?.partial, true)
  assert.equal(request?.missingDetails, 3)
  assert.equal(request?.deferredResults, 3)
  assert.deepEqual(request?.filesRead, [])
  assert.deepEqual(request?.filesModified, [{
    path: 'src/recent.ts',
    target: { kind: 'tool', id: 'diff_edit' },
    exactDiff: true,
  }])
  assert.deepEqual(request?.commands, [{
    outcome: 'unknown',
    target: { kind: 'message', index: messages.length - 1 },
    cancelled: false,
    exitCode: undefined,
    command: undefined,
  }])
  assert.equal(commandStatusLabel(request!.commands[0]!), 'Status unavailable')
  assert.equal(
    partialReviewSummary(analysis.review),
    '3 recorded actions have incomplete details in this snapshot; 3 tool results are previews without full output or diff details; 2 tool calls are missing from the analyzed history.',
  )
})

test('compare deux demandes et n’invente pas les deltas non mesurés', () => {
  const messages = [
    { role: 'user', timestamp: 100, content: 'Première.' },
    {
      role: 'assistant',
      content: [
        { type: 'toolCall', id: 'r1', name: 'read', arguments: { path: 'src/a.ts' } },
        { type: 'toolCall', id: 'e1', name: 'edit', arguments: { path: 'src/a.ts' } },
        { type: 'toolCall', id: 'b1', name: 'bash', arguments: { command: 'ls' } },
      ],
      usage: usage(10, 5, 20, 0, 0.02),
    },
    { role: 'toolResult', toolCallId: 'r1', toolName: 'read', isError: false },
    { role: 'toolResult', toolCallId: 'e1', toolName: 'edit', isError: false },
    { role: 'toolResult', toolCallId: 'b1', toolName: 'bash', isError: false },
    { role: 'user', timestamp: 200, content: 'Seconde.' },
    {
      role: 'assistant',
      content: [
        { type: 'toolCall', id: 'r2', name: 'read', arguments: { path: 'src/a.ts' } },
        { type: 'toolCall', id: 'r3', name: 'read', arguments: { path: 'src/b.ts' } },
        { type: 'toolCall', id: 'e2', name: 'edit', arguments: { path: 'src/c.ts' } },
        { type: 'toolCall', id: 'b2', name: 'bash', arguments: { command: 'ls' } },
        { type: 'toolCall', id: 'f1', name: 'read', arguments: { path: 'src/missing.ts' } },
      ],
      usage: usage(20, 10, 40, 0, 0.05),
    },
    { role: 'toolResult', toolCallId: 'r2', toolName: 'read', isError: false },
    { role: 'toolResult', toolCallId: 'r3', toolName: 'read', isError: false },
    { role: 'toolResult', toolCallId: 'e2', toolName: 'edit', isError: false },
    { role: 'toolResult', toolCallId: 'b2', toolName: 'bash', isError: false },
    { role: 'toolResult', toolCallId: 'f1', toolName: 'read', isError: true },
  ]
  const analysis = analyzeSession(messages, null, false, {
    requestDurations: new Map([[100, 1_000], [200, 2_500]]),
  })
  const [a, b] = analysis.review.requests
  const comparison = compareRequestReviews(a!, b!)

  assert.deepEqual(comparison.addedFiles, ['src/b.ts', 'src/c.ts'])
  assert.equal(comparison.cost.a, 0.02)
  assert.equal(comparison.cost.b, 0.05)
  assert.ok(Math.abs((comparison.cost.delta ?? 0) - 0.03) < 1e-9)
  assert.deepEqual(comparison.durationMs, { a: 1_000, b: 2_500, delta: 1_500 })
  assert.deepEqual(comparison.filesRead, { a: 1, b: 2, delta: 1 })
  assert.deepEqual(comparison.filesModified, { a: 1, b: 1, delta: 0 })
  assert.deepEqual(comparison.commands, { a: 1, b: 1, delta: 0 })
  assert.deepEqual(comparison.toolCalls, { a: 3, b: 5, delta: 2 })
  assert.deepEqual(comparison.failures, { a: 0, b: 1, delta: 1 })
  assert.equal(comparison.partial, false)

  const unmeasured = analyzeSession(messages, null, false, {
    requestDurations: new Map([[100, 1_000]]),
  })
  const second = { ...unmeasured.review.requests[1]!, costAvailable: false, durationMs: undefined }
  const missing = compareRequestReviews(unmeasured.review.requests[0]!, second)
  assert.deepEqual(missing.cost, { a: 0.02, b: undefined })
  assert.deepEqual(missing.durationMs, { a: 1_000, b: undefined })
  assert.equal(missing.partial, false)
})
