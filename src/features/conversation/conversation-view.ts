export const conversationViewDetails = {
  simple: { label: 'Simplified', description: 'Messages only, without tool calls' },
  'semi-detailed': { label: 'Semi-detailed', description: 'Tool headers with results on demand' },
  detailed: { label: 'Detailed', description: 'Tool calls with expandable previews' },
} as const

export type ConversationView = keyof typeof conversationViewDetails
