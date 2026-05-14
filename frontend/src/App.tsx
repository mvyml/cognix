import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneDark, oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism';
import {
  Send,
  Square,
  Settings,
  Zap,
  Code2,
  Globe,
  Terminal,
  DollarSign,
  Cpu,
  ChevronDown,
  X,
  Key,
  Copy,
  Check,
  Sun,
  Moon,
  Menu,
  Plus,
  Trash2,
  Wrench,
} from 'lucide-react';
import {
  streamChat,
  buildSessionStats,
  fetchModels,
  createSession,
  fetchSessions,
  fetchSessionMessages,
  deleteSession,
  fetchSettings,
  updateSettings,
} from './api';
import { SettingsModal } from './SettingsModal';
import { type ChatMessage, type CodingMode, type ModelConfig, type BackendSession } from './types';
import 'katex/dist/katex.min.css';
import './App.css';

// ─── Coding Mode System Prompts ────────────────────────────────────────────────

const SYSTEM_PROMPTS: Record<CodingMode, string> = {
  none: 'You are Cognix, a highly capable AI assistant. Be concise, accurate, and technical.',
  systems: `You are Cognix in Systems Mode — a senior C/OS engineer.
Rules:
- Always use snake_case for variables and functions.
- Prefer base C types: uint8_t, uint32_t, size_t, etc. over int/long.
- Explain memory layout, alignment, and safety implications explicitly.
- Include error checking for every system call (errno, return codes).
- Annotate heap allocations with their corresponding free() site.
- Default to C11 standard unless specified.`,
  web: `You are Cognix in Web Mode — a senior React/TypeScript engineer.
Rules:
- Use modern React patterns: hooks, functional components, custom hooks.
- Prefer TypeScript with strict types; avoid 'any'.
- Keep components small, focused, and composable.
- Use semantic HTML and accessible attributes (aria-*).
- Prefer CSS modules or Tailwind for styling — no inline styles for layout.
- Explain trade-offs when multiple approaches exist.`,
};

// ─── Utility helpers ───────────────────────────────────────────────────────────

function uid(): string {
  return Math.random().toString(36).slice(2, 10);
}

function formatCost(usd: number): string {
  return usd.toFixed(4);
}

function formatTokens(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function getToolActionLabel(name: string, argsStr: string): string {
  let path = '';
  // Try to extract path from partial or full JSON string
  const pathMatch = argsStr.match(/"path":\s*"([^"]*)/);
  if (pathMatch) path = pathMatch[1];

  switch (name) {
    case 'write_file':
      return path ? `Writing to ${path}...` : 'Writing file...';
    case 'read_file':
      return path ? `Reading ${path}...` : 'Reading file...';
    case 'list_directory':
      return path ? `Listing ${path || '.'}...` : 'Listing directory...';
    case 'search_replace':
      return path ? `Editing ${path}...` : 'Editing file...';
    case 'create_folder':
      return path ? `Creating folder ${path}...` : 'Creating folder...';
    case 'delete_folder':
      return path ? `Deleting ${path}...` : 'Deleting folder...';
    case 'get_cwd':
      return 'Checking current directory...';
    default:
      return `Calling ${name}...`;
  }
}

// ─── Code Block Component ──────────────────────────────────────────────────────

function CodeBlock({
  language,
  value,
  theme,
}: {
  language: string;
  value: string;
  theme: 'light' | 'dark';
}) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const style = useMemo(() => (theme === 'light' ? oneLight : oneDark), [theme]);

  return (
    <div className="code-block">
      <div className="code-block-header">
        <span className="code-lang">{language || 'code'}</span>
        <button className="copy-btn" onClick={copy} title="Copy code">
          {copied ? <Check size={13} /> : <Copy size={13} />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <SyntaxHighlighter
        style={style}
        language={language || 'text'}
        PreTag="div"
        customStyle={{
          margin: 0,
          borderRadius: '0 0 8px 8px',
          background: 'var(--code-bg)',
          fontSize: '0.82rem',
          lineHeight: '1.6',
        }}
        codeTagProps={{
          style: {
            backgroundColor: 'transparent',
          }
        }}
      >
        {value}
      </SyntaxHighlighter>
    </div>
  );
}

// ─── Message Bubble ────────────────────────────────────────────────────────────

const MessageBubble = React.memo(function MessageBubble({
  message,
  model,
  theme,
  isStreaming = false,
}: {
  message: ChatMessage;
  model: ModelConfig | undefined;
  theme: 'light' | 'dark';
  isStreaming?: boolean;
}) {
  const isUser = message.role === 'user';
  const isAssistant = message.role === 'assistant';
  const isTool = message.role === 'tool';

  return (
    <div className={`message ${message.role}`}>
      <div className="message-avatar">
        {isUser ? (
          <div className="avatar user-avatar">U</div>
        ) : isTool ? (
          <div className="avatar tool-avatar">
            <Wrench size={14} />
          </div>
        ) : (
          <div className="avatar ai-avatar">
            <Cpu size={14} />
          </div>
        )}
      </div>
      <div className="message-body">
        <div className="message-meta">
          <span className="message-role">
            {isUser ? 'You' : isTool ? `Tool: ${message.name}` : (model?.name || 'Cognix')}
          </span>
          <span className="message-time">
            {new Date(message.timestamp).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            })}
          </span>
        </div>
        <div className="message-content">
          {message.parts ? (
            message.parts.map((part, idx) => {
              if (part.type === 'text') {
                return (
                  <ReactMarkdown
                    key={idx}
                    remarkPlugins={[remarkGfm, remarkMath]}
                    rehypePlugins={[rehypeKatex]}
                    components={{
                      code({ className, children, ...props }) {
                        const match = /language-(\w+)/.exec(className || '');
                        const isBlock = !props.ref && match;
                        if (isBlock) {
                          return (
                            <CodeBlock
                              language={match[1]}
                              value={String(children).replace(/\n$/, '')}
                              theme={theme}
                            />
                          );
                        }
                        return (
                          <code className="inline-code" {...props}>
                            {children}
                          </code>
                        );
                      },
                    }}
                  >
                    {part.content}
                  </ReactMarkdown>
                );
              } else if (part.type === 'tool_call') {
                const actionLabel = getToolActionLabel(part.tool_call.function.name, part.tool_call.function.arguments);
                const isActuallyDone = part.isDone || !isStreaming;
                return (
                  <div key={idx} className="tool-calls-container interleaved">
                    <div className="tool-call-status">
                      <Wrench size={12} className={!isActuallyDone ? "tool-pulse" : ""} />
                      <span>{actionLabel}{isActuallyDone && <span className="done-status"> done</span>}</span>
                    </div>
                  </div>
                );
              }
              return null;
            })
          ) : isUser ? (
            <p className="user-text">{message.content}</p>
          ) : (
            <>
              {message.tool_calls && message.tool_calls.length > 0 && (
                <div className="tool-calls-container">
                  {message.tool_calls.map((tc: any, i: number) => {
                    const actionLabel = getToolActionLabel(tc.function.name, tc.function.arguments);
                    return (
                      <div key={i} className="tool-call-status">
                        <Terminal size={12} className={isStreaming ? "tool-pulse" : ""} />
                        <span>{actionLabel}{!isStreaming && <span className="done-status"> done</span>}</span>
                      </div>
                    );
                  })}
                </div>
              )}
              <ReactMarkdown
                remarkPlugins={[remarkGfm, remarkMath]}
                rehypePlugins={[rehypeKatex]}
                components={{
                  code({ className, children, ...props }) {
                    const match = /language-(\w+)/.exec(className || '');
                    const isBlock = !props.ref && match;
                    if (isBlock) {
                      return (
                        <CodeBlock
                          language={match[1]}
                          value={String(children).replace(/\n$/, '')}
                          theme={theme}
                        />
                      );
                    }
                    return (
                      <code className="inline-code" {...props}>
                        {children}
                      </code>
                    );
                  },
                }}
              >
                {message.content}
              </ReactMarkdown>
            </>
          )}
        </div>
        {isAssistant && message.usage && (
          <div className="message-stats">
            <span title="Prompt tokens">
              <Zap size={10} />
              {formatTokens(message.usage.promptTokens)}↑
            </span>
            <span title="Completion tokens">
              {formatTokens(message.usage.completionTokens)}↓
            </span>
            <span title="Cost" className="cost-badge">
              <DollarSign size={10} />
              {formatCost(message.usage.costUsd)}
            </span>
          </div>
        )}
      </div>
    </div>
  );
});


// ─── App ───────────────────────────────────────────────────────────────────────

export default function App() {
  const [apiKey, setApiKey] = useState<string>(
    () => localStorage.getItem('cognix_api_key') ?? ''
  );
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [models, setModels] = useState<ModelConfig[]>([]);
  const [selectedModelId, setSelectedModelId] = useState('');
  const [sessionId, setSessionId] = useState<number | null>(null);
  const [loadingModels, setLoadingModels] = useState(true);
  const [codingMode, setCodingMode] = useState<CodingMode>('none');
  const [streaming, setStreaming] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showModelDropdown, setShowModelDropdown] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>(
    () => (localStorage.getItem('cognix_theme') as 'light' | 'dark') ?? 'dark'
  );
  const [accentColor, setAccentColor] = useState<string>('#6366f1');
  const [isClosingSettings, setIsClosingSettings] = useState(false);
  const [customSystemPrompt, setCustomSystemPrompt] = useState<string>(SYSTEM_PROMPTS.none);

  // New State for Sessions & Favorites
  const [sessions, setSessions] = useState<BackendSession[]>([]);
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth > 1024);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [defaultModelId, setDefaultModelId] = useState<string>('');

  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const lastScrollTop = useRef(0);
  const sessionSwitchRef = useRef(false);
  const [autoScroll, setAutoScroll] = useState(true);

  const handleScroll = useCallback((e: React.UIEvent<HTMLElement>) => {
    const target = e.currentTarget;
    const { scrollTop, scrollHeight, clientHeight } = target;
    
    // Ignore if not actually scrollable
    if (scrollHeight <= clientHeight) return;

    const isScrollingUp = scrollTop < lastScrollTop.current;
    lastScrollTop.current = scrollTop;

    const distanceToBottom = scrollHeight - scrollTop - clientHeight;
    const isAtBottom = distanceToBottom < 50;

    if (isAtBottom) {
      setAutoScroll(true);
    } else if (isScrollingUp) {
      setAutoScroll(false);
    }
  }, []);

  const selectedModel = useMemo(
    () => models.find((m) => m.id === selectedModelId),
    [models, selectedModelId]
  );
  const sessionStats = useMemo(() => buildSessionStats(messages), [messages]);

  // 1. Load settings from database ONCE on mount — this is the source of truth
  const settingsLoadedRef = useRef(false);
  useEffect(() => {
    if (settingsLoadedRef.current) return;
    settingsLoadedRef.current = true;

    async function loadSettings() {
      try {
        const fetchedSettings = await fetchSettings().catch(() => ({} as Record<string, string>));

        if (fetchedSettings['cognix_accent']) setAccentColor(fetchedSettings['cognix_accent']);
        if (fetchedSettings['cognix_system_prompt']) setCustomSystemPrompt(fetchedSettings['cognix_system_prompt']);
        if (fetchedSettings['cognix_favorites']) setFavorites(JSON.parse(fetchedSettings['cognix_favorites']));
        if (fetchedSettings['cognix_theme']) {
          const remoteTheme = fetchedSettings['cognix_theme'] as 'light' | 'dark';
          setTheme(remoteTheme);
          localStorage.setItem('cognix_theme', remoteTheme);
        }

        // Apply API key from DB (this will trigger the models/sessions effect below)
        if (fetchedSettings['cognix_api_key']) {
          const remoteKey = fetchedSettings['cognix_api_key'];
          localStorage.setItem('cognix_api_key', remoteKey);
          setApiKey(remoteKey);
        }

        const savedDefault = fetchedSettings['cognix_default_model'] || '';
        if (savedDefault) {
          setDefaultModelId(savedDefault);
          localStorage.setItem('cognix_default_model', savedDefault);
        }
      } catch (err) {
        console.error('Failed to load settings:', err);
      }
    }
    loadSettings();
  }, []);

  // 2. Load models and sessions whenever apiKey changes (or on mount)
  useEffect(() => {
    async function loadData() {
      try {
        const [fetchedModels, fetchedSessions] = await Promise.all([
          fetchModels(apiKey),
          fetchSessions(),
        ]);

        setModels(fetchedModels);
        setSessions(fetchedSessions);

        if (fetchedModels.length > 0) {
          const savedDefault = localStorage.getItem('cognix_default_model') || '';
          const defaultExists = fetchedModels.find(m => m.id === savedDefault);
          setSelectedModelId(prev => prev || (defaultExists ? savedDefault : fetchedModels[0].id));
        }
      } catch (err) {
        console.error('Failed to load models/sessions:', err);
      } finally {
        setLoadingModels(false);
      }
    }
    loadData();
  }, [apiKey]);

  // Session Actions
  const startNewChat = useCallback(() => {
    setSessionId(null);
    setMessages([]);
    setCodingMode('none');
    setAutoScroll(true);
    sessionSwitchRef.current = true;
    
    // Auto-select default model on new chat
    if (defaultModelId && models.some(m => m.id === defaultModelId)) {
      setSelectedModelId(defaultModelId);
    }
    if (window.innerWidth < 768) setSidebarOpen(false);
  }, [defaultModelId, models]);

  const loadSession = useCallback(async (id: number) => {
    try {
      const data = await fetchSessionMessages(id);
      setSessionId(data.session.id);
      setSelectedModelId(data.session.model_id);
      setCodingMode(data.session.system_prompt_type as CodingMode);
      
      const mappedMessages: ChatMessage[] = data.messages.map((m) => ({
        id: String(m.id),
        role: m.role as 'system' | 'user' | 'assistant' | 'tool',
        content: m.content,
        name: m.name,
        tool_call_id: m.tool_call_id,
        tool_calls: m.tool_calls,
        timestamp: new Date(m.timestamp).getTime(),
        usage: m.usage ? {
          promptTokens: m.usage.prompt_tokens,
          completionTokens: m.usage.completion_tokens,
          totalTokens: m.usage.total_tokens,
          costUsd: m.usage.total_cost_usd,
        } : undefined,
        parts: m.parts
      }));
      
      setMessages(mappedMessages);
      if (window.innerWidth < 768) setSidebarOpen(false);
      setAutoScroll(true);
      sessionSwitchRef.current = true;
    } catch (err) {
      console.error("Failed to load session:", err);
    }
  }, []);

  const removeSession = useCallback(async (e: React.MouseEvent, id: number) => {
    e.stopPropagation();
    try {
      await deleteSession(id);
      setSessions(prev => prev.filter(s => s.id !== id));
      if (sessionId === id) {
        startNewChat();
      }
    } catch (err) {
      console.error("Failed to delete session:", err);
    }
  }, [sessionId, startNewChat]);

  const toggleFavorite = useCallback((modelId: string) => {
    setFavorites(prev => {
      const next = prev.includes(modelId) ? prev.filter(id => id !== modelId) : [...prev, modelId];
      return next;
    });
  }, []);

  // Auto-scroll to bottom on new messages
  useEffect(() => {
    if (autoScroll) {
      const behavior = sessionSwitchRef.current ? 'auto' : 'smooth';
      bottomRef.current?.scrollIntoView({ behavior });
      sessionSwitchRef.current = false;
    }
  }, [messages, autoScroll]);

  // Auto-resize textarea
  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 200)}px`;
    }
  }, [input]);

  const toggleTheme = useCallback(() => {
    // Compute the next theme eagerly
    const currentTheme = (localStorage.getItem('cognix_theme') as 'light' | 'dark') ?? 'dark';
    const nextTheme = currentTheme === 'light' ? 'dark' : 'light';

    // Synchronous DOM update function (for view transition)
    const applyTheme = () => {
      setTheme(nextTheme);
      localStorage.setItem('cognix_theme', nextTheme);
    };

    if (!document.startViewTransition) {
      applyTheme();
    } else {
      document.startViewTransition(() => {
        flushSync(applyTheme);
      });
    }

    // Persist to backend OUTSIDE the view transition — guaranteed to run
    updateSettings({ 'cognix_theme': nextTheme }).catch((err) =>
      console.error('Failed to persist theme change', err)
    );
  }, []);

  const closeSettings = useCallback(async () => {
    setIsClosingSettings(true);
    try {
      await updateSettings({
        'cognix_accent': accentColor,
        'cognix_system_prompt': customSystemPrompt,
        'cognix_favorites': JSON.stringify(favorites),
        'cognix_default_model': defaultModelId,
        'cognix_api_key': apiKey,
        'cognix_theme': theme
      });
    } catch (err) {
      console.error("Failed to save settings", err);
    }
    setTimeout(() => {
      setShowSettings(false);
      setIsClosingSettings(false);
    }, 250);
  }, [accentColor, customSystemPrompt, favorites, defaultModelId, apiKey, theme]);

  const saveApiKey = useCallback(async (key: string) => {
    localStorage.setItem('cognix_api_key', key);
    setApiKey(key);
    try {
      await updateSettings({ 'cognix_api_key': key });
    } catch (err) {
      console.error("Failed to persist API key", err);
    }
  }, []);

  const clearApiKey = useCallback(async () => {
    localStorage.removeItem('cognix_api_key');
    setApiKey('');
    try {
      await updateSettings({ 'cognix_api_key': '' });
    } catch (err) {
      console.error("Failed to clear API key on backend", err);
    }
  }, []);

  const cancelStream = useCallback(() => {
    abortRef.current?.abort();
    setStreaming(false);
  }, []);

  const sendMessage = useCallback(async () => {
    const text = input.trim();
    if (!text || streaming || !apiKey) return;

    setInput('');

    const userMsg: ChatMessage = {
      id: uid(),
      role: 'user',
      content: text,
      timestamp: Date.now(),
    };

    const assistantId = uid();
    const assistantMsg: ChatMessage = {
      id: assistantId,
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
    };

    setMessages((prev) => [...prev, userMsg, assistantMsg]);
    setStreaming(true);
    setAutoScroll(true);

    let activeSessionId = sessionId;

    try {
      // Create session on backend if this is the first message
      if (!activeSessionId) {
        const session = await createSession({
          name: text.slice(0, 30) + (text.length > 30 ? '...' : ''),
          model_id: selectedModelId,
          system_prompt_type: codingMode,
          system_prompt_text: customSystemPrompt,
        });
        activeSessionId = session.id;
        setSessionId(session.id);
        setSessions(prev => [session, ...prev]);
      }

      const controller = new AbortController();
      abortRef.current = controller;

      // Build message history for the API call
      const systemContent = customSystemPrompt || SYSTEM_PROMPTS[codingMode];
      const history = [
        { role: 'system' as const, content: systemContent },
        ...messages.map((m) => ({ 
          role: m.role as 'user' | 'assistant' | 'tool', 
          content: m.content,
          tool_call_id: m.tool_call_id,
          name: m.name,
          tool_calls: m.tool_calls
        })),
        { role: 'user' as const, content: text },
      ];

      // Tool call tracking: keyed by `turn_index` to handle cross-turn dedup
      const toolCallsBuffer: Record<string, any> = {};
      let globalPartCounter = 0;
      const keyToGlobalIdx: Record<string, number> = {};
      let currentTurn = 0;
      let lastWasToolCall = false;

      await streamChat(
        apiKey,
        selectedModelId,
        history,
        (delta, isNewTurn) => {
          if (isNewTurn) {
            currentTurn++;
            setMessages((prev) =>
              prev.map((m) => {
                if (m.id !== assistantId) return m;
                const parts = (m.parts || []).map(p => 
                  p.type === 'tool_call' ? { ...p, isDone: true } : p
                );
                return { ...m, parts };
              })
            );
            return;
          }
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== assistantId) return m;
              const parts = [...(m.parts || [])];
              const lastPart = parts[parts.length - 1];
              if (lastPart && lastPart.type === 'text') {
                parts[parts.length - 1] = { ...lastPart, content: lastPart.content + delta };
              } else if (delta) {
                parts.push({ type: 'text', content: delta });
              }
              return { ...m, content: m.content + delta, parts };
            })
          );
        },
        (usage) => {
          const costUsd = selectedModel
            ? (usage.promptTokens / 1_000_000) * selectedModel.input_cost_per_1m +
              (usage.completionTokens / 1_000_000) * selectedModel.output_cost_per_1m
            : 0;

          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId ? { ...m, usage: { ...usage, costUsd } } : m
            )
          );
        },
        controller.signal,
        activeSessionId,
        (tc) => {
          const localIdx = tc.index ?? 0;
          const key = `${currentTurn}_${localIdx}`;
          
          // Assign a global part index for each unique (turn, localIdx)
          if (!(key in keyToGlobalIdx)) {
            keyToGlobalIdx[key] = globalPartCounter++;
          }
          const globalIdx = keyToGlobalIdx[key];

          if (!toolCallsBuffer[key]) {
            toolCallsBuffer[key] = { id: tc.id, function: { name: '', arguments: '' } };
          }
          if (tc.id) toolCallsBuffer[key].id = tc.id;
          if (tc.function?.name) toolCallsBuffer[key].function.name += tc.function.name;
          if (tc.function?.arguments) toolCallsBuffer[key].function.arguments += tc.function.arguments;

          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== assistantId) return m;
              const parts = [...(m.parts || [])];
              const partIdx = parts.findIndex(p => p.type === 'tool_call' && p.index === globalIdx);
              
              if (partIdx !== -1) {
                parts[partIdx] = { ...parts[partIdx], tool_call: { ...toolCallsBuffer[key] } };
              } else {
                parts.push({ type: 'tool_call', index: globalIdx, tool_call: { ...toolCallsBuffer[key] } });
              }
              
              return { 
                ...m, 
                tool_calls: Object.values(toolCallsBuffer),
                parts 
              };
            })
          );
        }
      );
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? {
                  ...m,
                  content:
                    m.content ||
                    `⚠️ Error: ${(err as Error).message}`,
                }
              : m
          )
        );
      }
    } finally {
      setStreaming(false);
    }
  }, [input, streaming, apiKey, messages, selectedModel, codingMode]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  const modeIcons: Record<CodingMode, React.ReactNode> = {
    none: <Terminal size={14} />,
    systems: <Code2 size={14} />,
    web: <Globe size={14} />,
  };

  const modeLabels: Record<CodingMode, string> = {
    none: 'General',
    systems: 'Systems (C/OS)',
    web: 'Web (React/TS)',
  };

  if (loadingModels && apiKey) {
    return (
      <div className="loading-screen">
        <div className="logo">
          <Cpu className="logo-icon animate-pulse" size={32} />
          <span>Cognix</span>
        </div>
        <p>Syncing models from OpenRouter...</p>
      </div>
    );
  }

  return (
    <div
      className={`app ${theme}`}
      style={
        {
          '--accent': accentColor,
          '--accent-hover': accentColor + 'ee', 
          '--accent-dim': `${accentColor}15`,
          '--accent-glow': `${accentColor}4d`,
        } as React.CSSProperties
      }
    >
      {/* ── Settings Modal (Full Screen) ── */}
      {showSettings && (
        <SettingsModal
          isClosing={isClosingSettings}
          closeSettings={closeSettings}
          apiKey={apiKey}
          saveApiKey={saveApiKey}
          clearApiKey={clearApiKey}
          accentColor={accentColor}
          updateAccent={setAccentColor}
          favorites={favorites}
          toggleFavorite={toggleFavorite}
          customSystemPrompt={customSystemPrompt}
          setCustomSystemPrompt={setCustomSystemPrompt}
          defaultModelId={defaultModelId}
          updateDefaultModel={setDefaultModelId}
          models={models}
          messagesCount={messages.length}
          clearMessages={() => { setMessages([]); closeSettings(); }}
          systemPrompts={SYSTEM_PROMPTS}
        />
      )}
      
      <header className="header">
            <div className="header-left">
              <button 
                className="icon-btn menu-btn" 
                onClick={() => setSidebarOpen(prev => !prev)}
              >
                <Menu size={16} />
              </button>
              <div className="logo">
                <Zap size={18} className="logo-icon" />
                <span>Cognix</span>
              </div>
          {/* Model Selector */}
          <div className="model-selector">
            <button
              id="model-selector-btn"
              className="model-btn"
              onClick={() => setShowModelDropdown((v) => !v)}
            >
              <span
                className={`provider-dot provider-${selectedModel?.provider}`}
              />
              <span className="model-btn-text">
                {selectedModel?.name || 'Select Model'}
              </span>
              <ChevronDown size={13} className={showModelDropdown ? 'rotated' : ''} />
            </button>
            {showModelDropdown && (
              <div className="model-dropdown">
                {favorites.length > 0 && (
                  <div className="model-group">
                    <div className="model-group-header">Favorites</div>
                    {models.filter(m => favorites.includes(m.id)).map((m) => (
                      <button
                        key={m.id}
                        id={`model-option-${m.id.replace(/\//g, '-')}`}
                        className={`model-option ${m.id === selectedModelId ? 'active' : ''}`}
                        onClick={() => {
                          setSelectedModelId(m.id);
                          setShowModelDropdown(false);
                        }}
                      >
                        <span className={`provider-dot provider-${m.provider}`} />
                        <span className="model-option-label">{m.name}</span>
                        <span className="model-pricing">
                          ${m.input_cost_per_1m.toFixed(2)}/${m.output_cost_per_1m.toFixed(2)}
                        </span>
                      </button>
                    ))}
                    <div className="model-divider" />
                  </div>
                )}
                <div className="model-group">
                  <div className="model-group-header">All Models</div>
                  {models.filter(m => !favorites.includes(m.id)).map((m) => (
                    <button
                      key={m.id}
                      id={`model-option-${m.id.replace(/\//g, '-')}`}
                      className={`model-option ${m.id === selectedModelId ? 'active' : ''}`}
                      onClick={() => {
                        setSelectedModelId(m.id);
                        setShowModelDropdown(false);
                      }}
                    >
                      <span className={`provider-dot provider-${m.provider}`} />
                      <span className="model-option-label">{m.name}</span>
                      <span className="model-pricing">
                        ${m.input_cost_per_1m.toFixed(2)}/${m.output_cost_per_1m.toFixed(2)}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Coding Mode Toggle */}
          <div className="mode-tabs">
            {(['none', 'systems', 'web'] as CodingMode[]).map((mode) => (
              <button
                key={mode}
                id={`mode-${mode}`}
                className={`mode-tab ${codingMode === mode ? 'active' : ''}`}
                onClick={() => setCodingMode(mode)}
                title={modeLabels[mode]}
              >
                {modeIcons[mode]}
                <span className="mode-label">{modeLabels[mode]}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="header-right">
          {/* Session Stats */}
          {sessionStats.messageCount > 0 && (
            <div className="session-stats">
              <span className="stat">
                <Zap size={11} />
                {formatTokens(sessionStats.totalTokens)} tok
              </span>
              <span className="stat cost">
                <DollarSign size={11} />
                {formatCost(sessionStats.totalCostUsd)}
              </span>
            </div>
          )}
          <button
            id="theme-toggle"
            className="icon-btn"
            onClick={toggleTheme}
            title={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
          >
            {theme === 'dark' ? <Moon size={16} /> : <Sun size={16} />}
          </button>
          <button
            id="settings-btn"
            className={`icon-btn ${showSettings ? 'active' : ''}`}
            onClick={() => setShowSettings((v) => !v)}
            title="Settings"
          >
            <Settings size={16} />
          </button>
        </div>
      </header>

      <div className="app-layout">
        <aside className={`sidebar ${sidebarOpen ? 'open' : ''}`}>
          <div className="sidebar-header">
            <button className="new-chat-btn" onClick={startNewChat}>
              <Plus size={16} />
              <span>New Chat</span>
            </button>
            <button className="icon-btn close-sidebar" onClick={() => setSidebarOpen(false)}>
              <X size={16} />
            </button>
          </div>
          <div className="session-list">
            {sessions.length === 0 ? (
              <div className="empty-sessions">No previous sessions</div>
            ) : (
              sessions.map((s) => (
                <div 
                  key={s.id} 
                  className={`session-item ${s.id === sessionId ? 'active' : ''}`}
                  onClick={() => loadSession(s.id)}
                >
                  <div className="session-info">
                    <span className="session-title">{s.name}</span>
                    <span className="session-meta">{new Date(s.updated_at).toLocaleDateString()}</span>
                  </div>
                  <button 
                    className="delete-session" 
                    onClick={(e) => removeSession(e, s.id)}
                    title="Delete session"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))
            )}
          </div>
        </aside>

        <div className="main-content">

      {/* ── Chat Area ── */}
      <main className="chat-area" onScroll={handleScroll}>
        {messages.length === 0 ? (
          <div className="empty-state">
            <div className="empty-icon">
              <Zap size={40} />
            </div>
            <h1>Cognix</h1>
            {!apiKey ? (
              <div className="api-missing-notice">
                <p>To get started, please enter your OpenRouter API key in Settings.</p>
                <button className="btn-primary" onClick={() => setShowSettings(true)} style={{ marginTop: '16px', padding: '8px 20px' }}>
                  <Settings size={16} style={{ marginRight: '8px' }} />
                  Open Settings
                </button>
              </div>
            ) : (
              <p>
                Unified LLM interface powered by OpenRouter.
                <br />
                Switch models, modes, and track costs in real time.
              </p>
            )}
          </div>
        ) : (
          <div className="messages">
            {messages.filter(msg => msg.role !== 'tool').map((msg, idx, filtered) => (
              <MessageBubble
                key={msg.id}
                message={msg}
                model={selectedModel}
                theme={theme}
                isStreaming={streaming && idx === filtered.length - 1}
              />
            ))}
            {streaming && (
              <div className="typing-indicator">
                <span /><span /><span />
              </div>
            )}
            <div ref={bottomRef} />
          </div>
        )}
      </main>

      {/* ── Input Bar ── */}
      <footer className="input-bar">
        <div className="input-wrapper">
          <div className="mode-badge">
            {modeIcons[codingMode]}
            {modeLabels[codingMode]}
          </div>
          <textarea
            ref={textareaRef}
            id="chat-input"
            className="chat-textarea"
            placeholder={
              !apiKey 
                ? "API Key missing - Set it in Settings to start chatting..." 
                : codingMode === 'systems'
                ? 'Ask about C, OS internals, memory…'
                : codingMode === 'web'
                ? 'Ask about React, TypeScript, architecture…'
                : 'Message Cognix…'
            }
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            rows={1}
            disabled={streaming}
          />
          {streaming ? (
            <button
              id="stop-btn"
              className="send-btn stop"
              onClick={cancelStream}
              title="Stop generation"
            >
              <Square size={16} />
            </button>
          ) : (
            <button
              id="send-btn"
              className="send-btn"
              onClick={sendMessage}
              disabled={!input.trim()}
              title="Send (Enter)"
            >
              <Send size={16} />
            </button>
          )}
        </div>
        <div className="input-footer">
          <span>{selectedModel?.name || 'Cognix'}</span>
          <span>·</span>
          <span>
            ${(selectedModel?.input_cost_per_1m || 0).toFixed(2)}/$
            {(selectedModel?.output_cost_per_1m || 0).toFixed(2)} per 1M tokens
          </span>
          <span>·</span>
          <span>Shift+Enter for newline</span>
        </div>
      </footer>
      </div> {/* Close main-content */}
      </div> {/* Close app-layout */}

      {/* Close dropdowns on outside click */}
      {showModelDropdown && (
        <div
          className="backdrop"
          onClick={() => setShowModelDropdown(false)}
        />
      )}
    </div>

  );
}
