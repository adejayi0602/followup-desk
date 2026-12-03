// Typed client for the FollowUp Desk API. Everything is same-origin under /api.

export type Status = 'open' | 'waiting_on_customer' | 'escalated' | 'resolved';
export type Author = 'customer' | 'ai' | 'agent' | 'system';

export type ChatView = {
  token: string;
  businessName: string;
  subject: string;
  status: Status;
  customerName: string;
  messages: { id: number; author: Author; body: string; createdAt: string }[];
};

export type Agent = { id: string; name: string; email: string };

export type RequestSummary = {
  id: string;
  subject: string;
  status: Status;
  channel: 'email' | 'chat';
  aiEnabled: boolean;
  customer: { name: string; email: string };
  followupsSent: number;
  escalationReason: string | null;
  lastMessage: string | null;
  updatedAt: string;
  createdAt: string;
};

export type Message = {
  id: number;
  author: Author;
  kind: 'message' | 'followup' | 'note';
  body: string;
  channel: 'email' | 'chat' | 'internal';
  meta: Record<string, unknown>;
  createdAt: string;
};

export type RequestDetail = Omit<RequestSummary, 'lastMessage'> & { aiReplies: number; chatToken: string; messages: Message[] };

export type Settings = {
  businessName: string;
  tone: string;
  aiEnabled: boolean;
  followupAfterHours: number;
  maxFollowups: number;
  closeAfterFollowups: boolean;
  maxAiReplies: number;
  businessHoursStart: number;
  businessHoursEnd: number;
  businessDays: number[];
  timezone: string;
};

export type KnowledgeEntry = { id: string; title: string; content: string; updatedAt: string };

export type Stats = {
  open: number;
  waitingOnCustomer: number;
  escalated: number;
  resolved: number;
  last7Days: { newRequests: number; aiReplies: number; followupsSent: number; escalations: number; autoClosed: number };
};

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const TOKEN_KEY = 'followup-desk-token';
let token: string | null = (() => {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
})();

export function setToken(t: string | null) {
  token = t;
  try {
    if (t) localStorage.setItem(TOKEN_KEY, t);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage unavailable: session lasts until the tab closes */
  }
}
export const hasToken = () => !!token;

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'network', 'Could not reach the server. Check your connection and try again.');
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? 'unknown', data?.error?.message ?? `Request failed (${res.status}).`);
  return data as T;
}

export const api = {
  // customer
  info: () => call<{ businessName: string }>('GET', '/public/info'),
  startChat: (name: string, email: string, message: string) => call<ChatView>('POST', '/public/chat', { name, email, message }),
  chat: (t: string) => call<ChatView>('GET', `/public/chat/${t}`),
  sendChat: (t: string, message: string) => call<ChatView>('POST', `/public/chat/${t}/messages`, { message }),
  // agent
  login: (email: string, password: string) => call<{ token: string; agent: Agent }>('POST', '/auth/login', { email, password }),
  me: () => call<Agent>('GET', '/me'),
  requests: (status?: Status, q?: string) => {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (q) params.set('q', q);
    const qs = params.toString();
    return call<{ items: RequestSummary[] }>('GET', `/requests${qs ? `?${qs}` : ''}`);
  },
  request: (id: string) => call<RequestDetail>('GET', `/requests/${id}`),
  createRequest: (input: { customerName: string; customerEmail: string; subject: string; message: string }) => call<RequestDetail>('POST', '/requests', input),
  reply: (id: string, message: string) => call<RequestDetail>('POST', `/requests/${id}/reply`, { message }),
  note: (id: string, note: string) => call<RequestDetail>('POST', `/requests/${id}/notes`, { note }),
  setStatus: (id: string, status: Status) => call<RequestDetail>('POST', `/requests/${id}/status`, { status }),
  setAi: (id: string, enabled: boolean) => call<RequestDetail>('POST', `/requests/${id}/ai`, { enabled }),
  settings: () => call<Settings>('GET', '/settings'),
  saveSettings: (s: Partial<Settings>) => call<Settings>('PUT', '/settings', s),
  knowledge: () => call<{ items: KnowledgeEntry[] }>('GET', '/knowledge'),
  addKnowledge: (title: string, content: string) => call<KnowledgeEntry>('POST', '/knowledge', { title, content }),
  saveKnowledge: (id: string, title: string, content: string) => call<KnowledgeEntry>('PUT', `/knowledge/${id}`, { title, content }),
  deleteKnowledge: (id: string) => call<void>('DELETE', `/knowledge/${id}`),
  stats: () => call<Stats>('GET', '/stats'),
};

export const STATUS_LABEL: Record<Status, string> = {
  open: 'Needs reply',
  waiting_on_customer: 'Waiting on customer',
  escalated: 'Escalated',
  resolved: 'Resolved',
};

export function timeAgo(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}
