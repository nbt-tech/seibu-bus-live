import AsyncStorage from '@react-native-async-storage/async-storage';

const STORAGE_KEY = '@seibu-bus-live/diagnostics';
const MAX_ENTRIES = 300;
const DEDUPE_WINDOW_MS = 750;
const FLUSH_DELAY_MS = 350;
const MAX_PENDING_ENTRIES = 20;

export interface DiagnosticEntry {
  timestamp: string;
  event: string;
  details: Record<string, unknown>;
}

let writeQueue: Promise<void> = Promise.resolve();
let pendingEntries: DiagnosticEntry[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
const recentEvents = new Map<string, number>();

function sanitize(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') {
    return value
      .replace(
        /(acl:consumerKey|access_token|api[_-]?key|token)(\s*[=:]\s*)[^&\s"'`,]+/gi,
        '$1$2[REDACTED]',
      )
      .slice(0, 500);
  }
  if (value instanceof Error) {
    return { name: value.name, message: sanitize(value.message, depth + 1) };
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitize(item, depth + 1));
  }
  if (typeof value === 'object' && value !== null && depth < 3) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !/(token|api.?key|consumer.?key|latitude|longitude)/i.test(key))
        .slice(0, 20)
        .map(([key, item]) => [key, sanitize(item, depth + 1)]),
    );
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
    return value;
  }
  return String(value);
}

function isDiagnosticEntry(value: unknown): value is DiagnosticEntry {
  return (
    typeof value === 'object' &&
    value !== null &&
    'timestamp' in value &&
    typeof value.timestamp === 'string' &&
    'event' in value &&
    typeof value.event === 'string' &&
    'details' in value &&
    typeof value.details === 'object' &&
    value.details !== null &&
    !Array.isArray(value.details)
  );
}

function parseEntries(raw: string): DiagnosticEntry[] {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || !parsed.every(isDiagnosticEntry)) {
    throw new Error('保存された診断ログの形式が正しくありません。');
  }
  return parsed;
}

function sanitizeDetails(details: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(details)
      .filter(([key]) => !/(token|api.?key|consumer.?key|latitude|longitude)/i.test(key))
      .slice(0, 20)
      .map(([key, value]) => [key, sanitize(value, 1)]),
  );
}

export function recordDiagnostic(event: string, details: Record<string, unknown> = {}) {
  const sanitizedDetails = sanitizeDetails(details);
  const now = Date.now();
  const signature = JSON.stringify([event, sanitizedDetails]);
  const previousEventAt = recentEvents.get(signature);
  if (previousEventAt !== undefined && now - previousEventAt < DEDUPE_WINDOW_MS) {
    return;
  }
  recentEvents.set(signature, now);
  if (recentEvents.size > 500) {
    for (const [key, timestamp] of recentEvents) {
      if (now - timestamp >= DEDUPE_WINDOW_MS) recentEvents.delete(key);
    }
  }

  const entry: DiagnosticEntry = {
    timestamp: new Date().toISOString(),
    event,
    details: sanitizedDetails,
  };

  pendingEntries.push(entry);
  if (pendingEntries.length >= MAX_PENDING_ENTRIES) {
    void flushPendingEntries();
  } else if (!flushTimer) {
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void flushPendingEntries();
    }, FLUSH_DELAY_MS);
  }
}

async function flushPendingEntries() {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (pendingEntries.length === 0) {
    await writeQueue;
    return;
  }

  const batch = pendingEntries;
  pendingEntries = [];
  writeQueue = writeQueue
    .then(async () => {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      const entries = raw ? parseEntries(raw) : [];
      await AsyncStorage.setItem(
        STORAGE_KEY,
        JSON.stringify([...entries, ...batch].slice(-MAX_ENTRIES)),
      );
    })
    .catch((error: unknown) => {
      console.warn('診断ログを保存できませんでした', error);
    });
  await writeQueue;
}

export async function exportDiagnosticLog() {
  await flushPendingEntries();
  const raw = await AsyncStorage.getItem(STORAGE_KEY);
  if (!raw) return '診断ログはありません。';
  return parseEntries(raw).map((entry) => JSON.stringify(entry)).join('\n');
}

export async function flushDiagnosticLog() {
  await flushPendingEntries();
}
