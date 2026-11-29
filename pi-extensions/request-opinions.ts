import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'
import {
  createAgentSession,
  DefaultResourceLoader,
  getAgentDir,
  SessionManager,
} from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'

const toolName = 'request_opinions'
const reviewerCount = 2
const reviewerSystemPrompt =
  `You are an independent reviewer asked for a second opinion. Assess the question and context on their merits; do not assume the parent agent's conclusion is correct. When relevant, inspect the workspace yourself using the available read-only tools. Never modify files, run commands, delegate, or ask another model. Return a concise recommendation, the main reason for it, and any concrete point that should be verified. If the evidence is insufficient, say what is missing rather than guessing.`

const reviewGuidelines = [
  'Use request_opinions during reasoning when consequential technical choices remain genuinely open, or when an uncertain assumption could change the decision. Do not use it when reading the code or running a test can answer the question directly.',
  'Use request_opinions before declaring code ready only when the final change has a concrete risk such as data loss, permission changes, compatibility breakage, or a difficult-to-reverse operation. Do not request routine reviews for ordinary, low-risk edits.',
  'Send one focused question and the relevant facts or constraints as context. Two independent reviewers receive the same inputs and inspect the workspace separately; do not bias them with your preferred answer or prior reasoning.',
  'Treat the returned opinions as evidence, not votes. Verify actionable objections and make the decision yourself; do not run an automatic follow-up round.',
]

/** Registers two isolated, read-only second opinions for consequential decisions and code risks. */
export default function registerRequestOpinions(pi: ExtensionAPI): void {
  pi.registerTool({
    name: toolName,
    label: 'Request Opinions',
    description:
      'Get two independent opinions on a consequential technical decision or a concrete risk in code before declaring it ready.',
    promptSnippet: 'Ask two independent reviewers the same focused question in isolated sessions',
    promptGuidelines: reviewGuidelines,
    parameters: Type.Object({
      question: Type.String({ minLength: 1, maxLength: 2_000 }),
      context: Type.Optional(Type.String({ maxLength: 8_000 })),
    }),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const question = params.question.trim()
      const context = params.context?.trim()
      if (!question) return errorResult('The question must not be blank.')
      if (signal?.aborted) return errorResult('Opinion request cancelled.')
      if (!ctx.model)
        return errorResult(
          'Cannot request opinions because the parent session has no active model.',
        )

      const prompt = [
        `Question:\n${question}`,
        context ? `Context:\n${context}` : undefined,
        'Review the question independently. Inspect relevant workspace files when they can provide evidence.',
      ]
        .filter((part): part is string => part !== undefined)
        .join('\n\n')

      const opinions = await Promise.allSettled(
        Array.from({ length: reviewerCount }, () => requestOpinion(prompt, ctx, signal)),
      )
      const results = opinions.map((opinion, index) => {
        const label = `Opinion ${index + 1}`
        return opinion.status === 'fulfilled'
          ? `${label}:\n${opinion.value}`
          : `${label} failed: ${describeError(opinion.reason)}`
      })
      const failures = opinions.filter((opinion) => opinion.status === 'rejected').length
      if (failures === reviewerCount) {
        return errorResult(`Both opinion sessions failed. ${results.join('\n\n')}`)
      }
      return {
        content: [{ type: 'text' as const, text: results.join('\n\n') }],
        details: undefined,
      }
    },
  })
}

async function requestOpinion(
  prompt: string,
  ctx: ExtensionContext,
  signal: AbortSignal | undefined,
): Promise<string> {
  const session = await createAgentSession({
    cwd: ctx.cwd,
    model: ctx.model,
    thinkingLevel: ctx.thinkingLevel,
    tools: ['read', 'grep', 'find', 'ls'],
    sessionManager: SessionManager.inMemory(ctx.cwd),
    resourceLoader: new DefaultResourceLoader({
      cwd: ctx.cwd,
      agentDir: getAgentDir(),
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      systemPrompt: reviewerSystemPrompt,
    }),
  })

  const abort = () => void session.abort()
  signal?.addEventListener('abort', abort, { once: true })
  try {
    if (signal?.aborted) {
      await session.abort()
      throw new Error('Opinion request cancelled.')
    }
    await session.prompt(prompt)
    if (signal?.aborted) throw new Error('Opinion request cancelled.')
    const response = session.getLastAssistantText()?.trim()
    if (!response) throw new Error('The reviewer returned no text.')
    return response
  } finally {
    signal?.removeEventListener('abort', abort)
    session.dispose()
  }
}

function errorResult(message: string) {
  return {
    content: [{ type: 'text' as const, text: message }],
    details: undefined,
    isError: true,
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
