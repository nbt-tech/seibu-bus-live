import type {
  OdptBusRecord,
  OdptBusStopRecord,
  OdptBusTimetableRecord,
  OdptCalendar,
  OdptIdentifier,
  OdptReference,
} from '../types/odpt';

const API_BASE = 'https://api.odpt.org/api/v4';
const OPERATOR_ID = 'odpt.Operator:SeibuBus';
const STOPS_CACHE_TTL = 6 * 60 * 60 * 1000;
const TIMETABLE_CACHE_TTL = 15 * 60 * 1000;
const LIVE_BUS_CACHE_TTL = 15 * 1000;
const BUS_STOP_POLE_ID_PATTERN = /^odpt\.BusstopPole:[^\s/?#|]+$/;
const BUS_ROUTE_PATTERN_ID_PATTERN = /^odpt\.BusroutePattern:[^\s/?#|]+$/;
const CALENDAR_SUFFIXES: Record<OdptCalendar, readonly string[]> = {
  'odpt.Calendar:Weekday': ['Weekday', 'WeekdaySaturday', 'WeekdayHoliday', 'Everyday'],
  'odpt.Calendar:Saturday': ['Saturday', 'SaturdayHoliday', 'WeekdaySaturday', 'Everyday'],
  'odpt.Calendar:Holiday': ['Holiday', 'Sunday', 'SaturdayHoliday', 'WeekdayHoliday', 'Everyday'],
};

type OdptEndpoint = 'odpt:BusstopPole' | 'odpt:BusTimetable' | 'odpt:Bus';

export interface BusStop {
  id: string;
  idAliases: string[];
  routePatternIds: string[];
  name: string;
  kana: string;
  latitude: number;
  longitude: number;
}

export type BusTimetable = OdptBusTimetableRecord;

let stopsCache: { expiresAt: number; items: BusStop[] } | null = null;
let stopsRequest: Promise<BusStop[]> | null = null;
let stopNamesByPoleId = new Map<string, string>();
let liveBusCache: { expiresAt: number; items: OdptBusRecord[] } | null = null;
let liveBusRequest: Promise<OdptBusRecord[]> | null = null;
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

function assertBusRoutePatternId(routePatternId: string): void {
  if (!BUS_ROUTE_PATTERN_ID_PATTERN.test(routePatternId)) {
    throw new Error(`不正な系統パターンIDです: ${routePatternId || '(empty)'}`);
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
    routePatternIds: firstReferenceId(record['odpt:busroutePattern']),
    name: record['odpt:busstopPoleTitle'] || record['odpt:busstopPoleName'] || record['dc:title'] || '',
    kana: record['odpt:busstopPoleTitleKana'] || record['odpt:busstopPoleNameKana'] || '',
    latitude,
    longitude,
  };
}

export async function getBusStops(forceRefresh = false): Promise<BusStop[]> {
  if (!forceRefresh && stopsCache && stopsCache.expiresAt > Date.now()) return stopsCache.items;
  if (stopsRequest) return stopsRequest;
  const request = fetchRecords<OdptBusStopRecord>(
    makeUrl('odpt:BusstopPole', { 'odpt:operator': OPERATOR_ID }),
    'バス停データ',
  )
    .then((records) => {
      const items = records.map(mapStop).filter((stop): stop is BusStop => stop !== null);
      stopsCache = { expiresAt: Date.now() + STOPS_CACHE_TTL, items };
      stopNamesByPoleId = new Map();
      for (const stop of items) {
        stopNamesByPoleId.set(stop.id, stop.name);
        for (const alias of stop.idAliases) stopNamesByPoleId.set(alias, stop.name);
      }
      return items;
    })
    .finally(() => {
      if (stopsRequest === request) stopsRequest = null;
    });
  stopsRequest = request;
  return request;
}

export async function getLiveBuses(forceRefresh = false): Promise<OdptBusRecord[]> {
  if (liveBusRequest) return liveBusRequest;
  if (!forceRefresh && liveBusCache && liveBusCache.expiresAt > Date.now()) {
    return liveBusCache.items;
  }
  const request = fetchRecords<OdptBusRecord>(
    makeUrl('odpt:Bus', { 'odpt:operator': OPERATOR_ID }),
    'リアルタイム運行情報',
  )
    .then((items) => {
      liveBusCache = { expiresAt: Date.now() + LIVE_BUS_CACHE_TTL, items };
      return items;
    })
    .finally(() => {
      if (liveBusRequest === request) liveBusRequest = null;
    });
  liveBusRequest = request;
  return request;
}

async function getTimetablesForRoutePattern(
  routePatternId: string,
  forceRefresh = false,
): Promise<BusTimetable[]> {
  assertBusRoutePatternId(routePatternId);
  const cacheKey = routePatternId;
  const pending = timetableRequests.get(cacheKey);
  if (pending) return pending;
  const cached = timetableCache.get(cacheKey);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) return cached.items;

  const request = fetchRecords<BusTimetable>(
    makeUrl('odpt:BusTimetable', {
      'odpt:operator': OPERATOR_ID,
      'odpt:busroutePattern': routePatternId,
    }),
    '時刻表',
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

function matchesCalendar(record: BusTimetable, calendar: OdptCalendar): boolean {
  const id = referenceId(record['odpt:calendar']);
  if (!id) return false;
  const suffix = id.split(/[.:]/).pop();
  return suffix !== undefined && CALENDAR_SUFFIXES[calendar].includes(suffix);
}

function destinationName(record: BusTimetable): string | undefined {
  const lastStop = record['odpt:busTimetableObject']?.at(-1);
  const poleId = referenceId(lastStop?.['odpt:busstopPole']);
  const stopName = poleId ? stopNamesByPoleId.get(poleId) : undefined;
  return stopName || lastStop?.['odpt:note']?.split(':')[0] || record['dc:title'];
}

export async function getBusTimetablesForStops(
  stopIds: string[],
  routePatternIds: string[],
  calendar: OdptCalendar,
  forceRefresh = false,
): Promise<BusTimetable[]> {
  const uniqueStopIds = [...new Set(stopIds)];
  const uniqueRoutePatternIds = [...new Set(routePatternIds)];
  if (uniqueStopIds.length === 0 || uniqueRoutePatternIds.length === 0) return [];
  uniqueStopIds.forEach(assertBusStopPoleId);
  uniqueRoutePatternIds.forEach(assertBusRoutePatternId);

  const records = await Promise.all(
    uniqueRoutePatternIds.map((routePatternId) =>
      getTimetablesForRoutePattern(routePatternId, forceRefresh),
    ),
  );
  const stopIdSet = new Set(uniqueStopIds);
  const uniqueRecords = new Map<string, BusTimetable>();
  for (const record of records.flat()) {
    if (!matchesCalendar(record, calendar)) continue;
    const timetableObjects = record['odpt:busTimetableObject'] || [];
    const matchingObjects = timetableObjects.filter((item) =>
      stopIdSet.has(referenceId(item['odpt:busstopPole']) || ''),
    );
    if (matchingObjects.length === 0) continue;

    const matchingObjectSet = new Set(matchingObjects);
    const destination = destinationName(record);
    const matchingTimetable: BusTimetable = {
      ...record,
      'odpt:busTimetableObject': timetableObjects.map((item) =>
        matchingObjectSet.has(item) && !item['odpt:destinationSign']
          ? { ...item, 'odpt:destinationSign': destination }
          : item,
      ),
    };
    const id =
      referenceId(record['owl:sameAs']) || record['@id'] || JSON.stringify(record);
    uniqueRecords.set(id, matchingTimetable);
  }
  return [...uniqueRecords.values()];
}
