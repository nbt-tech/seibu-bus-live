import type {
  OdptBusStopRecord,
  OdptBusstopPoleTimetableRecord,
  OdptCalendar,
  OdptIdentifier,
  OdptReference,
} from '../types/odpt';

const API_BASE = 'https://api.odpt.org/api/v4';
const OPERATOR_ID = 'odpt.Operator:SeibuBus';
const STOPS_CACHE_TTL = 6 * 60 * 60 * 1000;
const TIMETABLE_CACHE_TTL = 15 * 60 * 1000;
const BUS_STOP_POLE_ID_PATTERN = /^odpt\.BusstopPole:[^\s/?#|]+$/;

type OdptEndpoint = 'odpt:BusstopPole' | 'odpt:BusstopPoleTimetable';

export interface BusStop {
  id: string;
  idAliases: string[];
  name: string;
  kana: string;
  latitude: number;
  longitude: number;
}

export type BusTimetable = OdptBusstopPoleTimetableRecord;

let stopsCache: { expiresAt: number; items: BusStop[] } | null = null;
let stopsRequest: Promise<BusStop[]> | null = null;
const timetableCache = new Map<string, { expiresAt: number; items: BusTimetable[] }>();
const timetableRequests = new Map<string, Promise<BusTimetable[]>>();

function apiKey() {
  const key = process.env.EXPO_PUBLIC_ODPT_API_KEY?.trim();
  if (!key || key === 'your_odpt_api_key_here') {
    throw new Error('ODPT APIキーが設定されていません。.env の EXPO_PUBLIC_ODPT_API_KEY を確認してください。');
  }
  return key;
}

function makeUrl(endpoint: OdptEndpoint, params: Record<string, string>) {
  const url = new URL(`${API_BASE}/${endpoint}`);
  Object.entries({ ...params, 'acl:consumerKey': apiKey() }).forEach(([key, value]) => {
    url.searchParams.set(key, value);
  });
  return url.toString();
}

function diagnosticUrl(url: string) {
  const safeUrl = new URL(url);
  if (safeUrl.searchParams.has('acl:consumerKey')) {
    safeUrl.searchParams.set('acl:consumerKey', '[REDACTED]');
  }
  return safeUrl.toString();
}

function redactApiKey(value: string, url: string) {
  const key = new URL(url).searchParams.get('acl:consumerKey');
  if (!key) return value;
  const encodedKey = new URLSearchParams({ key }).toString().slice('key='.length);
  return [key, encodeURIComponent(key), encodedKey].reduce(
    (result, candidate) => result.split(candidate).join('[REDACTED]'),
    value,
  );
}

function diagnosticBody(body: string, url: string) {
  const trimmedBody = redactApiKey(body, url).trim();
  return trimmedBody
    ? trimmedBody.slice(0, 2000) + (trimmedBody.length > 2000 ? '…' : '')
    : '(empty response body)';
}

async function fetchRecords<T>(url: string, label: string): Promise<T[]> {
  let response: Response;
  try {
    response = await fetch(url);
  } catch (error) {
    const detail = redactApiKey(error instanceof Error ? error.message : String(error), url);
    throw new Error(
      `${label}に接続できません。\nURL: ${diagnosticUrl(url)}\n詳細: ${detail}`,
    );
  }
  const body = await response.text();
  if (!response.ok) {
    throw new Error(
      `${label}の取得に失敗しました (HTTP ${response.status})。\n` +
        `URL: ${diagnosticUrl(url)}\nODPT応答: ${diagnosticBody(body, url)}`,
    );
  }
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new Error(
      `${label}の応答をJSONとして解析できません。\n` +
        `URL: ${diagnosticUrl(url)}\n応答: ${diagnosticBody(body, url)}`,
    );
  }
  if (!Array.isArray(payload)) {
    throw new Error(
      `${label}の応答形式が正しくありません。\n` +
        `URL: ${diagnosticUrl(url)}\n応答: ${diagnosticBody(body, url)}`,
    );
  }
  return payload as T[];
}

function assertBusStopPoleId(stopId: string): void {
  if (!isBusStopPoleId(stopId)) {
    throw new Error(
      `不正なバス停IDです: ${stopId || '(empty)'}。` +
        'ODPTの「odpt.BusstopPole:…」形式である必要があります。',
    );
  }
}

function isBusStopPoleId(value: string): boolean {
  return BUS_STOP_POLE_ID_PATTERN.test(value);
}

function toFiniteNumber(value: number | string | undefined) {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

function referenceId(reference: OdptReference | undefined): string | undefined {
  return typeof reference === 'string' ? reference : reference?.['@id'];
}

function firstReferenceId(
  reference: OdptReference | OdptReference[] | undefined,
): string[] {
  const values = Array.isArray(reference) ? reference : reference ? [reference] : [];
  return values.map(referenceId).filter((value): value is string => Boolean(value));
}

function identifierValues(value: OdptIdentifier | OdptIdentifier[] | undefined): string[] {
  const values = Array.isArray(value) ? value : value ? [value] : [];
  return values
    .map((item) => (typeof item === 'string' ? item : item['@id']))
    .filter((item): item is string => Boolean(item));
}

function mapStop(record: OdptBusStopRecord): BusStop | null {
  const latitude = toFiniteNumber(record['geo:lat']);
  const longitude = toFiniteNumber(record['geo:long']);
  if (latitude === null || longitude === null) return null;

  const identifiers = [
    ...new Set([
      ...(record['@id'] ? [record['@id']] : []),
      ...identifierValues(record['owl:sameAs']),
      ...identifierValues(record['dc:identifier']),
    ]),
  ];
  const id = identifiers.find(isBusStopPoleId);
  if (!id) return null;

  return {
    id,
    idAliases: identifiers.filter((identifier) => identifier !== id),
    name: record['odpt:busstopPoleTitle'] || record['odpt:busstopPoleName'] || record['dc:title'] || '',
    kana: record['odpt:busstopPoleTitleKana'] || record['odpt:busstopPoleNameKana'] || '',
    latitude,
    longitude,
  };
}

export async function getBusStops(forceRefresh = false): Promise<BusStop[]> {
  if (!forceRefresh && stopsCache && stopsCache.expiresAt > Date.now()) return stopsCache.items;
  if (!forceRefresh && stopsRequest) return stopsRequest;
  const request = fetchRecords<OdptBusStopRecord>(
    makeUrl('odpt:BusstopPole', { 'odpt:operator': OPERATOR_ID }),
    'バス停データ',
  )
    .then((records) => {
      const items = records.map(mapStop).filter((stop): stop is BusStop => stop !== null);
      stopsCache = { expiresAt: Date.now() + STOPS_CACHE_TTL, items };
      return items;
    })
    .finally(() => {
      if (stopsRequest === request) stopsRequest = null;
    });
  stopsRequest = request;
  return request;
}

function isCalendar(record: BusTimetable, calendar: OdptCalendar) {
  const value = record['odpt:calendar'];
  return (typeof value === 'string' ? value : value?.['@id']) === calendar;
}

function servesStop(record: BusTimetable, stopId: string) {
  const stopIds = firstReferenceId(record['odpt:busstopPole']);
  return stopIds.length === 0 || stopIds.includes(stopId);
}

export async function getBusTimetables(
  stopId: string,
  calendar: OdptCalendar,
  forceRefresh = false,
): Promise<BusTimetable[]> {
  assertBusStopPoleId(stopId);
  const cacheKey = `${stopId}|${calendar}`;
  const cached = timetableCache.get(cacheKey);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) return cached.items;
  const pending = timetableRequests.get(cacheKey);
  if (!forceRefresh && pending) return pending;

  const request = fetchRecords<BusTimetable>(
    makeUrl('odpt:BusstopPoleTimetable', {
      'odpt:operator': OPERATOR_ID,
      'odpt:busstopPole': stopId,
      'odpt:calendar': calendar,
    }),
    '時刻表',
  )
    .then((records) =>
      records.filter((record) => isCalendar(record, calendar) && servesStop(record, stopId)),
    )
    .then((items) => {
      timetableCache.set(cacheKey, {
        expiresAt: Date.now() + TIMETABLE_CACHE_TTL,
        items,
      });
      return items;
    })
    .finally(() => {
      if (timetableRequests.get(cacheKey) === request) timetableRequests.delete(cacheKey);
    });
  timetableRequests.set(cacheKey, request);
  return request;
}

export async function getBusTimetablesForStops(
  stopIds: string[],
  calendar: OdptCalendar,
): Promise<BusTimetable[]> {
  if (stopIds.length === 0) return [];
  const records = await Promise.all(
    [...new Set(stopIds)].map((stopId) => getBusTimetables(stopId, calendar)),
  );
  const uniqueRecords = new Map<string, BusTimetable>();
  records
    .flat()
    .forEach((record) =>
      uniqueRecords.set(
        referenceId(record['owl:sameAs']) || record['@id'] || JSON.stringify(record),
        record,
      ),
    );
  return [...uniqueRecords.values()];
}
