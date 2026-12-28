import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type FormEvent,
} from 'react'
import { Tooltip } from '../../components/Tooltip.tsx'
import type {
  JsonObject,
  PromptTemplate,
  SessionSnapshot,
  SessionSummary,
} from '../../../shared/types.ts'
import { maxComposerImages, prepareComposerImage, type ComposerImage } from './composer-images.ts'
import {
  dictationSupported,
  startDictation,
  type DictationPreferences,
  type DictationRecording,
} from './composer-dictation.ts'
import type { TranscriptionStatus } from '../../api.ts'
import {
  ensureCompactCommand,
  formatTokens,
  insertTranscript,
  isCommandDraft,
  isCompactCommandDraft,
  isObject,
  readComposerDraft,
  type MessageBehavior,
} from './composer-utils.ts'
import { ComposerAttachments } from './ComposerAttachments.tsx'
import { completeFileReference, fileReferenceAt } from './file-reference.ts'
import { useFileSuggestions, type ListEntries } from './useFileSuggestions.ts'
import { AgentSelect } from './selects/AgentSelect.tsx'
import { BehaviorSelect } from './selects/BehaviorSelect.tsx'
import { ModelSelect } from './selects/ModelSelect.tsx'
import { PromptSelect } from './selects/PromptSelect.tsx'
import { ThinkingSelect } from './selects/ThinkingSelect.tsx'
import { ComposerSelect } from './selects/ComposerSelect.tsx'
import { ComposerStatusBar } from './status-bar/ComposerStatusBar.tsx'

/** Static options for the Improve-prompt dropdown; hoisted to a module constant so the select never re-renders for it. */
const improveOptions = [
  { label: 'Clarify', value: 'clarify' },
  { label: 'Ideate', value: 'ideate' },
  { label: 'Precise', value: 'precise' },
]

/** Upper bound for one dictation, matching a comfortable paragraph of speech. */
const maxDictationMs = 120_000

/** Provides user input and session commands while reflecting the current Pi state. */
export const Composer = memo(function Composer({
  session,
  snapshot,
  agentBusy,
  agentOptions,
  agentOptionsLoading,
  selectedAgent,
  agentLoading,
  showAgentSelector,
  onAgentChange,
  onRequestAgentOptions,
  onCommand,
  commands,
  running,
  compacting,
  goalAvailable,
  goalMode,
  goalLocked,
  onGoalModeChange,
  onSend,
  onAbort,
  onImprovePrompt,
  onListEntries,
  dictation,
  transcriptionStatus,
  onTranscribe,
  onOpenDictationSetup,
  onSavePrompt,
  onError,
  requestedSelect,
  onSelectOpened,
  submitRequest = 0,
  focusRequest,
  draftRequest,
  onDraftApplied,
  onCanRecallChange,
  clearingQueue,
}: {
  session: SessionSummary
  snapshot: SessionSnapshot
  agentBusy: boolean
  agentOptions: string[]
  agentOptionsLoading: boolean
  selectedAgent: string
  agentLoading: boolean
  showAgentSelector: boolean
  onAgentChange: (agent: string) => void
  onRequestAgentOptions: () => void
  onCommand: (command: JsonObject) => Promise<JsonObject>
  commands: JsonObject[]
  running: boolean
  compacting: boolean
  goalAvailable: boolean
  goalMode: boolean
  goalLocked: boolean
  onGoalModeChange: (enabled: boolean) => void
  onSend: (
    message: string,
    images: JsonObject[],
    behavior: MessageBehavior,
    isCommand: boolean,
  ) => Promise<void>
  onAbort: () => Promise<JsonObject>
  onListEntries: ListEntries
  onImprovePrompt: (
    prompt: string,
    direction?: string,
  ) => Promise<{ prompt: string; cost?: number }>
  /** Persistent voice-input preferences owned by the settings feature. */
  dictation: DictationPreferences
  /** Backend prerequisites for local dictation; `null` while unknown. */
  transcriptionStatus: TranscriptionStatus | null
  /** Transcribes one recorded clip, optionally applying the cleanup pass. */
  onTranscribe: (
    audio: Blob,
    options: { clean: boolean; language: string },
  ) => Promise<{ text: string; cleaned: boolean; cleanupError?: string }>
  /** Opens the guided setup when the local recogniser is not installed yet. */
  onOpenDictationSetup: () => void
  onSavePrompt: (
    scope: 'global' | 'project',
    name: string,
    content: string,
  ) => Promise<PromptTemplate>
  onError: (cause: unknown) => void
  requestedSelect?: 'agent' | 'model' | 'thinking' | null
  onSelectOpened?: () => void
  submitRequest?: number
  focusRequest?: number
  draftRequest?: { id: string; message: string; behavior?: MessageBehavior }
  onDraftApplied?: (id: string) => void
  onCanRecallChange: (available: boolean) => void
  clearingQueue: boolean
}) {
  const draftStorageKey = `pi-livecraft.composer-draft.${session.id}`
  const [message, setMessage] = useState(() => readComposerDraft(draftStorageKey))
  const [images, setImages] = useState<ComposerImage[]>([])
  const [preparingImages, setPreparingImages] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [improving, setImproving] = useState(false)
  const [improvePreset, setImprovePreset] = useState('')
  const [previewingPrompt, setPreviewingPrompt] = useState(false)
  const [savedPrompts, setSavedPrompts] = useState<PromptTemplate[]>([])
  const [promptSave, setPromptSave] = useState<{
    content: string
    name: string
    scope: 'global' | 'project'
  }>()
  const [savingPrompt, setSavingPrompt] = useState(false)
  const [suggestion, setSuggestion] = useState<
    { original: string; improved: string; cost?: number }
  >()
  const [openSelect, setOpenSelect] = useState<'agent' | 'model' | 'thinking' | null>(null)
  const [dictating, setDictating] = useState<'idle' | 'recording' | 'transcribing'>('idle')
  const formRef = useRef<HTMLFormElement>(null)
  const recordingRef = useRef<DictationRecording | undefined>(undefined)
  const pendingCaretRef = useRef<number | undefined>(undefined)
  const promptSaveDialogRef = useRef<HTMLDialogElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const promptPreviewOriginal = useRef<string | undefined>(undefined)
  const agentTriggerRef = useRef<HTMLButtonElement>(null)
  const modelTriggerRef = useRef<HTMLButtonElement>(null)
  const thinkingTriggerRef = useRef<HTMLButtonElement>(null)
  const draftPersistTimerRef = useRef<number>(0)
  const [completionCaret, setCompletionCaret] = useState<number>()
  const [completionIndex, setCompletionIndex] = useState(0)
  const [behavior, setBehavior] = useState<MessageBehavior>('steer')
  const [toolsOpen, setToolsOpen] = useState(false)
  const model = isObject(snapshot.state?.model) ? snapshot.state.model : null
  const currentModel = model && typeof model.id === 'string' && typeof model.provider === 'string'
    ? `${model.provider}/${model.id}`
    : ''
  const selectedModel = snapshot.models.find((item) =>
    `${item.provider}/${item.id}` === currentModel
  )
  const modelInput = selectedModel?.input ?? model?.input
  const supportsImages = Array.isArray(modelInput) && modelInput.includes('image')
  const thinking = typeof snapshot.state?.thinkingLevel === 'string'
    ? snapshot.state.thinkingLevel
    : 'off'
  // Keep a ref to the latest draft so stable callbacks can read it without re-creating on every keystroke.
  const messageRef = useRef(message)
  messageRef.current = message
  /** Snapshot commands augmented with the local compact command when Pi doesn't expose it. */
  const allCommands = ensureCompactCommand(commands)
  const commandPending = isCommandDraft(message, allCommands)
  const promptTemplates = useMemo(() =>
    [...savedPrompts, ...snapshot.promptTemplates].filter((
      prompt,
      index,
      all,
    ) => all.findIndex((candidate) => candidate.name === prompt.name) === index), [
    savedPrompts,
    snapshot.promptTemplates,
  ])

  // Stable open-change handlers so memoized selects never re-render on a keystroke.
  const handleAgentOpenChange = useCallback(
    (open: boolean) => setOpenSelect(open ? 'agent' : null),
    [],
  )
  const handleModelOpenChange = useCallback(
    (open: boolean) => setOpenSelect(open ? 'model' : null),
    [],
  )
  const handleThinkingOpenChange = useCallback(
    (open: boolean) => setOpenSelect(open ? 'thinking' : null),
    [],
  )
  const handlePromptOpenChange = useCallback(() => setOpenSelect(null), [])

  useEffect(() => {
    if (submitRequest > 0) formRef.current?.requestSubmit()
  }, [submitRequest])

  useEffect(() => {
    if (promptSave && !promptSaveDialogRef.current?.open) promptSaveDialogRef.current?.showModal()
  }, [promptSave])

  // oxlint-disable react-hooks/exhaustive-deps
  useEffect(() => {
    if ((focusRequest ?? 0) > 0) textareaRef.current?.focus()
  }, [focusRequest])

  useEffect(() => {
    if (!requestedSelect) return
    if (requestedSelect === 'agent' && agentOptions.length === 0) {
      onRequestAgentOptions()
      return
    }
    const trigger = requestedSelect === 'agent'
      ? agentTriggerRef.current
      : requestedSelect === 'model'
      ? modelTriggerRef.current
      : thinkingTriggerRef.current
    if (trigger && !trigger.getClientRects().length) setToolsOpen(true)
    setOpenSelect(requestedSelect)
    trigger?.focus()
    onSelectOpened?.()
  }, [onSelectOpened, requestedSelect, agentOptions.length, onRequestAgentOptions])

  const canRecall = !message && !images.length && !preparingImages && !submitting
    && dictating === 'idle' && !previewingPrompt && !draftRequest
  useLayoutEffect(() => onCanRecallChange(canRecall), [canRecall, onCanRecallChange])

  const appliedDraftId = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!draftRequest || draftRequest.id === appliedDraftId.current) return
    appliedDraftId.current = draftRequest.id
    // A recall can finish after a session switch, or recover unexpected text from another client.
    const existing = draftRequest.behavior ? messageRef.current : ''
    setDraftMessage(existing ? `${existing}\n\n${draftRequest.message}` : draftRequest.message)
    if (draftRequest.behavior) setBehavior(draftRequest.behavior)
    textareaRef.current?.focus()
    onDraftApplied?.(draftRequest.id)
  }, [draftRequest, onDraftApplied])

  // Stop a forgotten recording so it cannot produce an unbounded clip.
  // oxlint-disable react-hooks/exhaustive-deps
  useEffect(() => {
    if (dictating !== 'recording') return
    const timer = window.setTimeout(() => void transcribeDraft(), maxDictationMs)
    return () => window.clearTimeout(timer)
  }, [dictating])

  // Restore the caret after React has applied the new draft to the textarea.
  useLayoutEffect(() => {
    const caret = pendingCaretRef.current
    if (caret === undefined) return
    pendingCaretRef.current = undefined
    const textarea = textareaRef.current
    if (!textarea) return
    // A voice-only interaction should not summon the on-screen keyboard.
    if (!window.matchMedia('(pointer: coarse)').matches) textarea.focus()
    textarea.setSelectionRange(caret, caret)
  }, [message, completionCaret])

  // Place the caret at the end when the browser restores focus on refresh.
  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (textarea && document.activeElement === textarea) {
      textarea.setSelectionRange(textarea.value.length, textarea.value.length)
    }
  }, [])

  /** Persists the draft to storage, tolerating unavailable storage (private browsing). */
  const persistDraft = useCallback((text: string): void => {
    try {
      if (text) window.localStorage.setItem(draftStorageKey, text)
      else window.localStorage.removeItem(draftStorageKey)
    } catch {
      // Storage can be unavailable in private browsing; the in-memory draft still works.
    }
  }, [draftStorageKey])

  // Flush the pending draft on unmount so switching sessions within the debounce window cannot drop the write.
  // During a prompt preview messageRef holds the preview text; prefer the saved original so the preview is never persisted.
  useEffect(() => {
    return () => {
      if (draftPersistTimerRef.current) {
        window.clearTimeout(draftPersistTimerRef.current)
        persistDraft(promptPreviewOriginal.current ?? messageRef.current)
      }
    }
  }, [persistDraft])

  const reference = completionCaret === undefined
    ? undefined
    : fileReferenceAt(message, completionCaret)
  const files = useFileSuggestions(session.cwd, reference, onListEntries)
  const completions: { name: string; description?: string }[] = reference
    ? files.names.map((name) => ({ name }))
    : completionCaret === message.length && message.startsWith('/')
    ? allCommands
      .filter((command) =>
        String(command.name).toLowerCase().includes(message.slice(1).toLowerCase())
      )
      .map((command) => ({
        name: String(command.name),
        description: typeof command.description === 'string' ? command.description : undefined,
      }))
    : []
  const completionOpen = !!reference || completions.length > 0
  const selectedIndex = Math.min(completionIndex, completions.length - 1)
  const fileStatus = files.loading
    ? 'Loading files…'
    : files.failed
    ? 'Could not list this directory'
    : 'No matching files'

  useLayoutEffect(() => {
    const selectedOption = formRef.current?.querySelector<HTMLElement>(
      '.slash-commands [aria-selected="true"]',
    )
    selectedOption?.scrollIntoView({ block: 'nearest' })
  }, [completionCaret, selectedIndex, completions.length])

  useEffect(() => {
    if (!completionOpen) return
    const handlePointerDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Node)) return
      const dropdown = formRef.current?.querySelector<HTMLElement>('.slash-commands')
      if (dropdown?.contains(event.target)) return
      setCompletionCaret(undefined)
    }
    document.addEventListener('pointerdown', handlePointerDown)
    return () => document.removeEventListener('pointerdown', handlePointerDown)
  }, [completionOpen])

  /** Updates the visible draft immediately and persists it on a debounce so typing never blocks on storage I/O. */
  const setDraftMessage = useCallback((nextMessage: string): void => {
    setCompletionCaret(undefined)
    setCompletionIndex(0)
    setMessage(nextMessage)
    messageRef.current = nextMessage
    window.clearTimeout(draftPersistTimerRef.current)
    draftPersistTimerRef.current = window.setTimeout(() => {
      persistDraft(nextMessage)
      draftPersistTimerRef.current = 0
    }, 400)
  }, [persistDraft])

  function selectCompletion(name: string): void {
    textareaRef.current?.focus()
    if (!reference) {
      setDraftMessage(`/${name} `)
      return
    }
    const inserted = completeFileReference(message, reference, name)
    pendingCaretRef.current = inserted.caret
    setDraftMessage(inserted.text)
    if (inserted.directory) setCompletionCaret(inserted.caret)
  }

  /** Shows a template without persisting it, retaining the existing draft until a selection is made. */
  const previewPrompt = useCallback((prompt: PromptTemplate): void => {
    if (promptPreviewOriginal.current === undefined)
      promptPreviewOriginal.current = messageRef.current
    setPreviewingPrompt(true)
    setMessage(prompt.content)
  }, [])

  /** Restores the draft when a prompt menu preview ends without an explicit selection. */
  const endPromptPreview = useCallback((): void => {
    if (promptPreviewOriginal.current === undefined) return
    setMessage(promptPreviewOriginal.current)
    messageRef.current = promptPreviewOriginal.current
    promptPreviewOriginal.current = undefined
    setPreviewingPrompt(false)
  }, [])

  /** Replaces and persists the draft after a prompt template has been explicitly selected. */
  const selectPrompt = useCallback((prompt: PromptTemplate): void => {
    promptPreviewOriginal.current = undefined
    setPreviewingPrompt(false)
    setDraftMessage(prompt.content)
    textareaRef.current?.focus()
  }, [setDraftMessage])

  /** Opens a blank naming dialog for the selected Pi prompt scope. */
  const openPromptSaveDialog = useCallback((scope: 'global' | 'project'): void => {
    setPromptSave({ content: messageRef.current, name: '', scope })
  }, [])

  /** Persists the named template while keeping the dialog open when the backend rejects it. */
  async function savePrompt(): Promise<void> {
    if (!promptSave || savingPrompt) return
    if (!promptSaveDialogRef.current?.querySelector('input')?.reportValidity()) return
    setSavingPrompt(true)
    try {
      const saved = await onSavePrompt(promptSave.scope, promptSave.name, promptSave.content)
      setSavedPrompts((current) => [
        saved,
        ...current.filter((prompt) => prompt.name !== saved.name),
      ])
      promptSaveDialogRef.current?.close()
      setPromptSave(undefined)
    } catch (cause) {
      onError(cause)
    } finally {
      setSavingPrompt(false)
    }
  }

  /** Sends text and images in the same RPC command, restoring the draft on failure. */
  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (clearingQueue || submitting || dictating === 'transcribing') return
    const draft = dictating === 'recording' ? await transcribeDraft() : messageRef.current
    const nextMessage = draft.trim()
    if (preparingImages || (!nextMessage && images.length === 0)) return
    if (images.length > 0 && !supportsImages) {
      onError('The selected model does not accept images.')
      return
    }
    setSubmitting(true)
    setSuggestion(undefined)
    setDraftMessage('')
    setImages([])
    try {
      if (isCompactCommandDraft(nextMessage)) {
        // Pi answers a compact command only once summarization ends. Awaiting it here would keep
        // `submitting` true and lock the draft for the whole compaction.
        void onCommand({ type: 'compact' }).catch(onError)
        return
      }
      await onSend(
        nextMessage,
        images.map(({ data, mimeType }) => ({ type: 'image', data, mimeType })),
        behavior,
        commandPending,
      )
    } catch (cause) {
      setDraftMessage(nextMessage)
      setImages(images)
      onError(cause)
    } finally {
      setSubmitting(false)
    }
  }

  /** Produces an isolated rewrite while preserving the source text for an explicit comparison. */
  const improveDraft = useCallback(async (direction?: string): Promise<void> => {
    const original = messageRef.current.trim()
    if (!original || improving) return
    setImproving(true)
    setSuggestion(undefined)
    try {
      const result = await onImprovePrompt(original, direction)
      setSuggestion({ original, improved: result.prompt, cost: result.cost })
    } catch (cause) {
      onError(cause)
    } finally {
      setImproving(false)
      setImprovePreset('')
    }
  }, [improving, onImprovePrompt, onError])

  /** Triggers an isolated rewrite when the user picks an Improve preset. */
  const handleImproveValueChange = useCallback((value: string) => {
    setImprovePreset(value)
    void improveDraft(value)
  }, [improveDraft])

  /** Opens the microphone, reporting an unavailable device or an unsupported browser. */
  async function startDictating(): Promise<void> {
    if (!dictationSupported()) {
      onError(new Error('This browser cannot record audio for dictation.'))
      return
    }
    if (recordingRef.current) return
    try {
      recordingRef.current = await startDictation()
      setDictating('recording')
    } catch (cause) {
      onError(cause)
    }
  }

  /**
   * Stops the microphone, transcribes the clip, and inserts the text at the caret.
   *
   * Returns the resulting draft so `submit()` can send the dictated text in the
   * same gesture, without waiting for a re-render.
   */
  async function transcribeDraft(): Promise<string> {
    const recording = recordingRef.current
    recordingRef.current = undefined
    if (!recording) return messageRef.current
    setDictating('transcribing')
    try {
      const audio = await recording.stop()
      const result = await onTranscribe(audio, {
        clean: dictation.cleanup,
        language: dictation.language,
      })
      const textarea = textareaRef.current
      const start = textarea?.selectionStart ?? messageRef.current.length
      const end = textarea?.selectionEnd ?? start
      const inserted = insertTranscript(messageRef.current, result.text, start, end)
      messageRef.current = inserted.text
      pendingCaretRef.current = inserted.caret
      setDraftMessage(inserted.text)
      if (result.cleanupError) {
        onError(new Error(`Transcription inserted without cleanup: ${result.cleanupError}`))
      }
      return inserted.text
    } catch (cause) {
      onError(cause)
      return messageRef.current
    } finally {
      setDictating('idle')
    }
  }

  const dictationLabel = transcriptionStatus?.available === false
    ? 'Set up voice dictation'
    : dictating === 'recording'
    ? 'Stop dictation and insert text'
    : dictating === 'transcribing'
    ? 'Transcribing…'
    : 'Dictate with your voice'

  function startFileReference(): void {
    const textarea = textareaRef.current
    if (!textarea) return
    const inserted = insertTranscript(message, '@', textarea.selectionStart, textarea.selectionEnd)
    textarea.focus()
    pendingCaretRef.current = inserted.caret
    setDraftMessage(inserted.text)
    setCompletionCaret(inserted.caret)
  }

  function handlePaste(event: ReactClipboardEvent<HTMLTextAreaElement>): void {
    const files = Array.from(event.clipboardData.files).filter((file) =>
      file.type.startsWith('image/')
    )
    if (files.length === 0 || submitting) return
    event.preventDefault()
    const pastedText = event.clipboardData.getData('text/plain')
    const { selectionEnd, selectionStart } = event.currentTarget
    if (pastedText)
      setDraftMessage(
        `${message.slice(0, selectionStart)}${pastedText}${message.slice(selectionEnd)}`,
      )

    void addImages(files)
  }

  /** Prepare both picked and pasted images before allowing the draft to be sent. */
  async function addImages(files: File[]): Promise<void> {
    if (preparingImages || submitting) return
    const remaining = maxComposerImages - images.length
    if (remaining <= 0) {
      onError(`A message can contain at most ${maxComposerImages} images.`)
      return
    }
    setPreparingImages(true)
    try {
      const prepared = await Promise.all(files.slice(0, remaining).map(prepareComposerImage))
      const accepted = prepared.filter((image): image is ComposerImage => image !== null)
      setImages((current) => [...current, ...accepted].slice(0, maxComposerImages))
      if (accepted.length !== files.length)
        onError(`Some images could not be prepared (maximum: ${maxComposerImages}).`)
    } catch (cause) {
      onError(cause)
    } finally {
      setPreparingImages(false)
    }
  }

  const stats = snapshot.stats
  const contextUsage = stats?.contextUsage
  const contextPercentValue = typeof contextUsage?.percent === 'number'
    ? Math.round(contextUsage.percent)
    : null
  const contextPercent = contextPercentValue === null ? '—' : `${contextPercentValue}%`
  const contextTokens = typeof contextUsage
          ?.tokens === 'number' && typeof contextUsage.contextWindow === 'number'
    ? `${formatTokens(contextUsage.tokens)}/${formatTokens(contextUsage.contextWindow)}`
    : 'Unavailable'
  const cost = typeof stats?.cost === 'number' ? `$${stats.cost.toFixed(2)}` : '—'
  const contextClass = typeof contextUsage?.percent === 'number'
    ? contextUsage.percent >= 75
      ? 'context-danger'
      : contextUsage.percent >= 50
      ? 'context-warning'
      : ''
    : ''

  return (
    <form
      className={`composer${previewingPrompt ? ' previewing-prompt' : ''}`}
      inert={clearingQueue}
      onSubmit={(event) => void submit(event)}
      ref={formRef}
    >
      {images.length > 0 && (
        <div aria-label='Images to send' className='composer-images'>
          {images.map((image, index) => (
            <div className='composer-image' key={image.id}>
              <img
                alt={`Image ${index + 1} to send`}
                src={`data:${image.mimeType};base64,${image.data}`}
              />
              <button
                aria-label={`Remove image ${index + 1}`}
                disabled={submitting}
                onClick={() => setImages((current) => current.filter(({ id }) => id !== image.id))}
                type='button'
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
      {completions.length > 0 && (
        <div
          aria-label={reference ? 'Workspace files' : 'Commands'}
          className='slash-commands'
          id='composer-completions'
          role='listbox'
        >
          {completions.map(({ name, description }, index) => (
            <div
              aria-selected={index === selectedIndex}
              className={`slash-command-item${index === selectedIndex ? ' selected' : ''}`}
              id={`completion-${index}`}
              key={name}
              onClick={() => selectCompletion(name)}
              onMouseDown={(event) => event.preventDefault()}
              role='option'
              title={reference ? reference.directory + name : undefined}
            >
              <span className='slash-command-name'>{reference ? name : `/${name}`}</span>
              {description && <span className='slash-command-desc'>{description}</span>}
            </div>
          ))}
        </div>
      )}
      {reference && !completions.length && (
        <div className='slash-commands completion-status' role='status'>
          {fileStatus}
        </div>
      )}
      <textarea
        aria-label='Message'
        aria-autocomplete='list'
        aria-controls={completions.length ? 'composer-completions' : undefined}
        aria-activedescendant={completions.length ? `completion-${selectedIndex}` : undefined}
        disabled={submitting}
        enterKeyHint='enter'
        onPaste={handlePaste}
        ref={textareaRef}
        value={message}
        onChange={(event) => {
          setDraftMessage(event.currentTarget.value)
          setCompletionCaret(event.currentTarget.selectionStart)
        }}
        onSelect={(event) => {
          const { selectionStart, selectionEnd } = event.currentTarget
          if (selectionStart !== selectionEnd || selectionStart !== completionCaret)
            setCompletionCaret(undefined)
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (
            event.key === 'Enter'
            && (event.shiftKey || window.matchMedia('(pointer: coarse)').matches)
          ) return
          if (completionOpen && event.key === 'Escape') {
            event.preventDefault()
            setCompletionCaret(undefined)
            return
          }
          if (files.loading && event.key === 'Enter') {
            event.preventDefault()
            return
          }
          if (completions.length) {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              const step = event.key === 'ArrowDown' ? 1 : -1
              setCompletionIndex((index) =>
                Math.max(0, Math.min(index + step, completions.length - 1))
              )
              return
            }
            if (event.key === 'Enter' || event.key === 'Tab') {
              event.preventDefault()
              selectCompletion(completions[selectedIndex].name)
              return
            }
          }
          if (event.key === 'Enter') {
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }
        }}
        placeholder='Ask Pi…  @ files, / commands'
        rows={2}
      />
      {suggestion && (
        <section
          aria-label='Prompt improvement suggestion'
          aria-live='polite'
          className='prompt-suggestion'
        >
          <div className='prompt-comparison'>
            <div>
              <strong>Original</strong>
              <p>{suggestion.original}</p>
            </div>
            <div>
              <strong>Suggestion</strong>
              <p>{suggestion.improved}</p>
            </div>
          </div>
          <div className='prompt-suggestion-meta'>
            {suggestion.cost !== undefined && (
              <span className='prompt-improvement-cost'>
                Improvement cost: ${suggestion.cost.toFixed(4)}
              </span>
            )}
          </div>
          <div className='prompt-suggestion-actions'>
            <button
              onClick={() => {
                setSuggestion(undefined)
                textareaRef.current?.focus()
              }}
              type='button'
            >
              Ignore
            </button>
            <button
              className='accept'
              onClick={() => {
                setDraftMessage(suggestion.improved)
                setSuggestion(undefined)
                textareaRef.current?.focus()
              }}
              type='button'
            >
              Use suggestion
            </button>
          </div>
        </section>
      )}
      <div className='composer-footer'>
        <div className='composer-actions'>
          <ComposerAttachments
            disabled={submitting || previewingPrompt}
            imagesDisabled={preparingImages || images.length >= maxComposerImages}
            onImages={(files) => void addImages(files)}
            onReference={startFileReference}
          />
          <button
            aria-controls='composer-tools'
            aria-expanded={toolsOpen}
            aria-label='Composer tools'
            className='icon-button composer-tools-toggle'
            onClick={() => setToolsOpen((open) => !open)}
            type='button'
          >
            <svg aria-hidden='true' viewBox='0 0 20 20'>
              <circle cx='4' cy='10' r='1.6' />
              <circle cx='10' cy='10' r='1.6' />
              <circle cx='16' cy='10' r='1.6' />
            </svg>
          </button>
          <div id='composer-tools' className={`composer-tools${toolsOpen ? ' open' : ''}`}>
            <ModelSelect
              models={snapshot.models}
              currentModel={currentModel}
              onCommand={onCommand}
              onError={onError}
              open={openSelect === 'model'}
              onOpenChange={handleModelOpenChange}
              triggerRef={modelTriggerRef}
            />
            {goalAvailable && (
              <Tooltip
                label={goalLocked
                  ? 'Goal runs until complete'
                  : goalMode
                  ? 'Disable goal mode'
                  : 'Send the next message as a pi-goal objective'}
              >
                <button
                  aria-label={goalMode ? 'Disable goal mode' : 'Enable goal mode'}
                  aria-pressed={goalMode}
                  className={`goal-toggle${goalMode ? ' active' : ''}`}
                  disabled={goalLocked}
                  onClick={() => onGoalModeChange(!goalMode)}
                  type='button'
                >
                  <svg aria-hidden='true' viewBox='0 0 16 16'>
                    <path d='M8 1.5 9.6 6.4 14.5 8l-4.9 1.6L8 14.5l-1.6-4.9L1.5 8l4.9-1.6L8 1.5Z' />
                  </svg>
                  Goal
                </button>
              </Tooltip>
            )}
            {showAgentSelector && (
              <AgentSelect
                agentOptions={agentOptions}
                selectedAgent={selectedAgent}
                agentLoading={agentLoading}
                agentBusy={agentBusy || agentOptionsLoading}
                onAgentChange={onAgentChange}
                onRequestOptions={onRequestAgentOptions}
                open={openSelect === 'agent'}
                onOpenChange={handleAgentOpenChange}
                triggerRef={agentTriggerRef}
              />
            )}
            <ThinkingSelect
              thinking={thinking}
              onCommand={onCommand}
              onError={onError}
              open={openSelect === 'thinking'}
              onOpenChange={handleThinkingOpenChange}
              triggerRef={thinkingTriggerRef}
            />
            <Tooltip label='Insert a configured prompt'>
              <PromptSelect
                canSave={Boolean(message.trim()) && !previewingPrompt}
                onOpenChange={handlePromptOpenChange}
                onPreview={previewPrompt}
                onPreviewEnd={endPromptPreview}
                onSave={openPromptSaveDialog}
                onSelect={selectPrompt}
                prompts={promptTemplates}
              />
            </Tooltip>

            <Tooltip label='Improve prompt'>
              <ComposerSelect
                ariaLabel='Improve prompt'
                disabled={improving || submitting || !message.trim()}
                onValueChange={handleImproveValueChange}
                options={improveOptions}
                loading={improving}
                placeholder='Improve'
                tone='improve'
                value={improvePreset}
              />
            </Tooltip>
          </div>
          <div className='composer-primary-actions'>
            {running && <BehaviorSelect behavior={behavior} onChange={setBehavior} />}
            {running && (
              <Tooltip label='Stop generation'>
                <button
                  aria-label='Stop generation'
                  className='icon-button danger'
                  onClick={() => void onAbort().catch(onError)}
                  type='button'
                >
                  <svg aria-hidden='true' viewBox='0 0 16 16'>
                    <rect height='8' rx='1.5' width='8' x='4' y='4' />
                  </svg>
                </button>
              </Tooltip>
            )}
            {dictation.enabled && (
              <Tooltip label={dictationLabel}>
                <button
                  aria-label={dictationLabel}
                  className={`icon-button dictation${
                    dictating === 'recording' ? ' recording' : ''
                  }`}
                  disabled={dictating === 'transcribing' || submitting}
                  onClick={() => {
                    if (transcriptionStatus?.available === false) onOpenDictationSetup()
                    else if (dictating === 'recording') void transcribeDraft()
                    else void startDictating()
                  }}
                  type='button'
                >
                  {dictating === 'transcribing'
                    ? <span aria-hidden='true' className='composer-select-spinner' />
                    : dictating === 'recording'
                    ? (
                      <svg aria-hidden='true' viewBox='0 0 24 24'>
                        <rect height='9' rx='2' width='9' x='7.5' y='7.5' />
                      </svg>
                    )
                    : (
                      <svg aria-hidden='true' viewBox='0 0 24 24'>
                        <path d='M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2Z' />
                      </svg>
                    )}
                </button>
              </Tooltip>
            )}
            <Tooltip label={commandPending ? 'Run command' : 'Send message'}>
              <button
                aria-label={commandPending ? 'Run command' : 'Send message'}
                className={`icon-button send${commandPending ? ' command' : ''}`}
                disabled={submitting || preparingImages || dictating === 'transcribing'
                  || (!message.trim() && images.length === 0 && dictating !== 'recording')}
                type='submit'
              >
                {commandPending
                  ? (
                    <svg aria-hidden='true' viewBox='0 0 16 16'>
                      <path d='M9.2 1.5 3.5 8.4h3.2l-.3 6.1 6.1-7.4H9.1l.1-5.6Z' />
                    </svg>
                  )
                  : (
                    <svg aria-hidden='true' viewBox='0 0 16 16'>
                      <path
                        d='M8 14V2m-5 5 5-5 5 5'
                        stroke='currentColor'
                        strokeWidth='1.7'
                        strokeLinejoin='round'
                        strokeLinecap='round'
                        fill='none'
                      />
                    </svg>
                  )}
              </button>
            </Tooltip>
          </div>
        </div>
        <ComposerStatusBar
          session={session}
          running={running}
          compacting={compacting}
          cost={cost}
          contextClass={contextClass}
          contextTokens={contextTokens}
          contextPercent={contextPercent}
          contextPercentValue={contextPercentValue}
        />
      </div>
      {promptSave && (
        <dialog
          aria-labelledby='prompt-save-title'
          className='prompt-save-dialog'
          onCancel={(event) => {
            if (savingPrompt) event.preventDefault()
            else setPromptSave(undefined)
          }}
          onClose={() => setPromptSave(undefined)}
          ref={promptSaveDialogRef}
        >
          <div>
            <header>
              <span>{promptSave.scope === 'global' ? 'Global prompt' : 'Project prompt'}</span>
              <h2 id='prompt-save-title'>Save prompt</h2>
              <p>
                {promptSave.scope === 'global'
                  ? '~/.pi/agent/prompts/<name>.md'
                  : '.pi/prompts/<name>.md'}
              </p>
            </header>
            <label htmlFor='prompt-save-name'>Prompt name</label>
            <input
              aria-describedby='prompt-save-hint'
              autoFocus
              id='prompt-save-name'
              maxLength={80}
              onChange={(event) => setPromptSave({ ...promptSave, name: event.target.value })}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return
                event.preventDefault()
                void savePrompt()
              }}
              pattern='[A-Za-z0-9][A-Za-z0-9_-]{0,79}'
              required
              spellCheck={false}
              value={promptSave.name}
            />
            <small id='prompt-save-hint'>
              Letters, numbers, hyphens, and underscores. This becomes the /command name.
            </small>
            <div className='prompt-save-actions'>
              <button
                disabled={savingPrompt}
                onClick={() => promptSaveDialogRef.current?.close()}
                type='button'
              >
                Cancel
              </button>
              <button
                className='primary'
                disabled={savingPrompt}
                onClick={() => void savePrompt()}
                type='button'
              >
                {savingPrompt ? 'Saving…' : 'Save prompt'}
              </button>
            </div>
          </div>
        </dialog>
      )}
    </form>
  )
})
