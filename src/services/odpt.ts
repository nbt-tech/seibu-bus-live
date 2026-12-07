import type {
  OdptBusStopRecord,
  OdptBusTimetableRecord,
  OdptCalendar,
  OdptReference,
} from '../types/odpt';

const API_BASE = 'https://api.odpt.org/api/v4';
const OPERATOR_ID = 'odpt.Operator:SeibuBus';
const STOPS_CACHE_TTL = 6 * 60 * 60 * 1000;
const TIMETABLE_CACHE_TTL = 15 * 60 * 1000;

export interface BusStop {
  id: string;
  name: string;
  kana: string;
  latitude: number;
  longitude: number;
}

export type BusTimetable = OdptBusTimetableRecord;

let stopsCache: { expiresAt: number; items: BusStop[] } | null = null;
let stopsRequest: Promise<BusStop[]> | null = null;
const timetableCache = new Map<string, { expiresAt: number; items: BusTimetable[] }>();
const timetableRequests = new Map<string, Promise<BusTimetable[]>>();

function apiKey() {
  const key = process.env.EXPO_PUBLIC_ODPT_API_KEY;
  if (!key || key === 'your_odpt_api_key_here') {
    throw new Error('ODPT APIキーが設定されていません。.env の EXPO_PUBLIC_ODPT_API_KEY を確認してください。');
  }
  return key;
}

function makeUrl(path: string, params: Record<string, string>) {
  const url = new URL(`${API_BASE}/${path}`);
  Object.entries({ ...params, 'acl:consumerKey': apiKey() }).forEach(([key, value]) => {
    url.searchParams.set(key, value);
  });
  return url.toString();
}

async function fetchRecords<T>(url: string, label: string): Promise<T[]> {
  let response: Response;
  try {
    response = await fetch(url);
  } catch {
    throw new Error(`${label}に接続できません。通信環境を確認してください。`);
  }
  if (!response.ok) {
    throw new Error(`${label}の取得に失敗しました (HTTP ${response.status})。`);
  }
  const payload: unknown = await response.json();
  if (!Array.isArray(payload)) {
    throw new Error(`${label}の応答形式が正しくありません。`);
  }
  return payload as T[];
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

function mapStop(record: OdptBusStopRecord): BusStop | null {
  const latitude = toFiniteNumber(record['geo:lat']);
  const longitude = toFiniteNumber(record['geo:long']);
  if (!record['@id'] || latitude === null || longitude === null) return null;
  return {
    id: record['@id'],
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
  const cacheKey = `${stopId}|${calendar}`;
  const cached = timetableCache.get(cacheKey);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) return cached.items;
  const pending = timetableRequests.get(cacheKey);
  if (!forceRefresh && pending) return pending;

  const request = fetchRecords<BusTimetable>(
    makeUrl('odpt:BusTimetable', {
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
  const records = await Promise.all(
    [...new Set(stopIds)].map((stopId) => getBusTimetables(stopId, calendar)),
  );
  const uniqueRecords = new Map<string, BusTimetable>();
  records.flat().forEach((record) => uniqueRecords.set(record['@id'], record));
  return [...uniqueRecords.values()];
}
