export const conversationViewDetails = {
  simple: { label: 'Simplified', description: 'Messages only, without tool calls' },
  'semi-detailed': { label: 'Semi-detailed', description: 'Tool headers with results on demand' },
  detailed: { label: 'Detailed', description: 'Tool calls with results open by default' },
} as const

export type ConversationView = keyof typeof conversationViewDetails
