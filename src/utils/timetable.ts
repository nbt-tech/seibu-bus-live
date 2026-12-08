import type { BusTimetable } from '../services/odpt';
import type {
  OdptBusRecord,
  OdptBusTimetableObject,
  OdptCalendar,
  OdptReference,
} from '../types/odpt';

const MAX_SHARED_DIRECTION_STOPS = 12;

export interface Departure {
  departure: Date;
  timetable: BusTimetable;
  timetableObject: OdptBusTimetableObject;
  liveBusNumber?: string;
  liveObservedAt?: Date;
  liveFromStopId?: string;
}

export interface ItineraryStop {
  id: string;
  stopId: string;
  name: string;
  time: Date | null;
  timeLabel: string;
  isSelectedStop: boolean;
}

export interface TimetableChoice {
  key: string;
  destination: string;
  route: string;
  direction: string;
  label: string;
}

export interface TimetableDirectionGroup {
  key: string;
  label: string;
  routes: string[];
  choiceKeys: string[];
}

export interface LiveArrivalOptions {
  stopIds: readonly string[];
  stopNames: ReadonlyMap<string, string>;
  now: Date;
}

export interface LiveArrivalDiagnostics {
  freshBuses: number;
  busesWithRoutePattern: number;
  timetableMatches: number;
  sourceStopMatches: number;
  arrivalEstimates: number;
  excludedTerminals: number;
}

export interface LiveArrivalAnalysis {
  predictions: Departure[];
  diagnostics: LiveArrivalDiagnostics;
}

export const CALENDAR_OPTIONS: { calendar: OdptCalendar; label: string }[] = [
  { calendar: 'odpt.Calendar:Weekday', label: '平日' },
  { calendar: 'odpt.Calendar:Saturday', label: '土曜' },
  { calendar: 'odpt.Calendar:Holiday', label: '休日' },
];

export function getCalendarForDate(date: Date): OdptCalendar {
  if (isJapanesePublicHoliday(date) || date.getDay() === 0) return 'odpt.Calendar:Holiday';
  if (date.getDay() === 6) return 'odpt.Calendar:Saturday';
  return 'odpt.Calendar:Weekday';
}

function dateKey(date: Date) {
  return `${date.getMonth() + 1}-${date.getDate()}`;
}

function equinoxDay(year: number, spring: boolean) {
  const baseYear = year - 1980;
  const coefficient = spring ? 20.8431 : 23.2488;
  return Math.floor(coefficient + 0.242194 * baseYear - Math.floor(baseYear / 4));
}

function thirdMonday(year: number, month: number) {
  const firstDay = new Date(year, month - 1, 1).getDay();
  return 1 + ((8 - firstDay) % 7) + 14;
}

function secondMonday(year: number, month: number) {
  const firstDay = new Date(year, month - 1, 1).getDay();
  return 1 + ((8 - firstDay) % 7) + 7;
}

function publicHolidayKeys(year: number): Set<string> {
  const fixed = [
    '1-1',
    '2-11',
    ...(year >= 2020 ? ['2-23'] : []),
    '4-29',
    '5-3',
    '5-4',
    '5-5',
    ...(year >= 2016 ? ['8-11'] : []),
    '11-3',
    '11-23',
  ];
  const dates = new Set(fixed);
  dates.add(`3-${equinoxDay(year, true)}`);
  dates.add(`9-${equinoxDay(year, false)}`);
  dates.add(`1-${secondMonday(year, 1)}`);
  dates.add(`7-${thirdMonday(year, 7)}`);
  dates.add(`9-${thirdMonday(year, 9)}`);
  dates.add(`10-${secondMonday(year, 10)}`);

  const baseDates = [...dates].map((key) => {
    const [month, day] = key.split('-').map(Number);
    return new Date(year, month - 1, day);
  });
  for (const date of baseDates) {
    if (date.getDay() !== 0) continue;
    const substitute = new Date(date);
    do {
      substitute.setDate(substitute.getDate() + 1);
    } while (dates.has(dateKey(substitute)));
    dates.add(dateKey(substitute));
  }

  const first = new Date(year, 0, 2);
  const last = new Date(year, 11, 30);
  for (const date = new Date(first); date <= last; date.setDate(date.getDate() + 1)) {
    if (date.getDay() === 0 || dates.has(dateKey(date))) continue;
    const previous = new Date(date);
    previous.setDate(previous.getDate() - 1);
    const next = new Date(date);
    next.setDate(next.getDate() + 1);
    if (dates.has(dateKey(previous)) && dates.has(dateKey(next))) dates.add(dateKey(date));
  }
  return dates;
}

function isJapanesePublicHoliday(date: Date) {
  return publicHolidayKeys(date.getFullYear()).has(dateKey(date));
}

function referenceLabel(reference: OdptReference | undefined) {
  if (!reference) return undefined;
  if (typeof reference === 'string') {
    const readable = reference.split(/[.:/]/).filter(Boolean).pop();
    return readable?.replace(/_/g, ' ');
  }
  return (
    reference['odpt:destinationSign'] ||
    reference['odpt:busroutePatternTitle'] ||
    reference['odpt:busrouteTitle'] ||
    reference['odpt:busstopPoleTitle'] ||
    reference['odpt:busstopPoleTitleKana'] ||
    reference['dc:title'] ||
    reference['@id']?.split(/[.:/]/).filter(Boolean).pop()?.replace(/_/g, ' ')
  );
}

function referenceId(reference: OdptReference | undefined) {
  return typeof reference === 'string' ? reference : reference?.['@id'];
}

function sortByNaturalJapanese(left: string, right: string) {
  return left.normalize('NFKC').localeCompare(right.normalize('NFKC'), 'ja', {
    numeric: true,
    sensitivity: 'base',
  });
}

export function getDestinationChoiceKey(destination: string) {
  return JSON.stringify({ destination });
}

function getDirectionChoices(choiceKey: string): string[] | null {
  try {
    const parsed: unknown = JSON.parse(choiceKey);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'directionChoices' in parsed &&
      Array.isArray(parsed.directionChoices) &&
      parsed.directionChoices.every((key) => typeof key === 'string')
    ) {
      return parsed.directionChoices;
    }
  } catch {
    return null;
  }
  return null;
}

export function getDestinationFromChoiceKey(choiceKey: string): string | null {
  try {
    const parsed: unknown = JSON.parse(choiceKey);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'destination' in parsed &&
      typeof parsed.destination === 'string'
    ) {
      return parsed.destination;
    }
  } catch {
    return null;
  }
  return null;
}

export function getTimetableDestination(
  timetable: BusTimetable,
  timetableObject?: OdptBusTimetableObject,
) {
  return (
    referenceLabel(timetableObject?.['odpt:destinationSign']) ||
    referenceLabel(
      timetable['odpt:busTimetableObject']?.find((item) => item['odpt:destinationSign'])
        ?.['odpt:destinationSign'],
    ) ||
    '行き先情報なし'
  );
}

export function getTimetableRoute(
  timetable: BusTimetable,
  timetableObject?: OdptBusTimetableObject,
) {
  const firstObject = timetableObject || timetable['odpt:busTimetableObject']?.[0];
  return (
    referenceLabel(timetable['dc:title']) ||
    referenceLabel(timetable['odpt:busroutePattern']) ||
    referenceLabel(firstObject?.['odpt:busroutePattern']) ||
    referenceLabel(timetable['odpt:busroute']) ||
    referenceLabel(firstObject?.['odpt:busroute']) ||
    '系統情報なし'
  );
}

export function getTimetableDirection(timetable: BusTimetable) {
  const value = timetable['odpt:busDirection'];
  if (!value) return '方面情報なし';
  if (value.endsWith(':Inbound')) return '上り';
  if (value.endsWith(':Outbound')) return '下り';
  return referenceLabel(value) || value;
}

export function getDepartureDestination(departure: Departure) {
  return getTimetableDestination(departure.timetable, departure.timetableObject);
}

export function getDepartureRoute(departure: Departure) {
  return getTimetableRoute(departure.timetable, departure.timetableObject);
}

export function getTimetableChoices(
  timetables: BusTimetable[],
  stopIds: readonly string[] = [],
  stopNames: ReadonlyMap<string, string> = new Map(),
): TimetableChoice[] {
  const choices = new Map<string, TimetableChoice>();
  const stopIdSet = new Set(stopIds);
  const selectedStopNames = getSelectedStopNames(stopIds, stopNames);
  for (const timetable of timetables) {
    if (endsAtSelectedStop(timetable, stopIdSet, selectedStopNames)) continue;
    const timetableObjects =
      timetable['odpt:busTimetableObject']?.filter(
        (item) =>
          item['odpt:departureTime'] &&
          (stopIdSet.size === 0 || stopIdSet.has(referenceId(item['odpt:busstopPole']) || '')),
      ) || [];
    for (const timetableObject of timetableObjects) {
      const destination = getTimetableDestination(timetable, timetableObject);
      const route = getTimetableRoute(timetable, timetableObject);
      const direction = getTimetableDirection(timetable);
      const key = JSON.stringify([destination, route, direction]);
      if (choices.has(key)) continue;
      choices.set(key, {
        key,
        destination,
        route,
        direction,
        label: [destination, route, direction === '方面情報なし' ? null : direction]
          .filter(Boolean)
          .join(' ・ '),
      });
    }
  }
  return [...choices.values()].sort(
    (a, b) =>
      sortByNaturalJapanese(a.route, b.route) ||
      sortByNaturalJapanese(a.destination, b.destination) ||
      sortByNaturalJapanese(a.direction, b.direction),
  );
}

export function getTimetableDirectionGroups(
  timetables: BusTimetable[],
  stopIds: readonly string[],
  stopNames: ReadonlyMap<string, string>,
): TimetableDirectionGroup[] {
  const choices = getTimetableChoices(timetables, stopIds, stopNames);
  const stopIdSet = new Set(stopIds);
  const choiceByKey = new Map(choices.map((choice) => [choice.key, choice]));
  const choicesByCommonStop = new Map<string, Set<string>>();

  for (const timetable of timetables) {
    const objects = timetable['odpt:busTimetableObject'] || [];
    for (let index = 0; index < objects.length; index += 1) {
      const object = objects[index];
      if (!object['odpt:departureTime']) continue;
      if (!stopIdSet.has(referenceId(object['odpt:busstopPole']) || '')) continue;

      const choiceKey = JSON.stringify([
        getTimetableDestination(timetable, object),
        getTimetableRoute(timetable, object),
        getTimetableDirection(timetable),
      ]);
      if (!choiceByKey.has(choiceKey)) continue;

      let downstreamStopCount = 0;
      let previousStopName: string | undefined;
      for (const downstream of objects.slice(index + 1)) {
        const poleId = referenceId(downstream['odpt:busstopPole']);
        if (!poleId || stopIdSet.has(poleId)) continue;
        const name = poleId ? stopNames.get(poleId) : undefined;
        if (!name) continue;
        const normalizedName = normalizeDestination(name);
        if (previousStopName === normalizedName) continue;
        downstreamStopCount += 1;
        previousStopName = normalizedName;

        const choicesForStop = choicesByCommonStop.get(normalizedName) || new Set<string>();
        choicesForStop.add(choiceKey);
        choicesByCommonStop.set(normalizedName, choicesForStop);
        if (downstreamStopCount === MAX_SHARED_DIRECTION_STOPS) break;
      }
    }
  }

  const parentByChoice = new Map(choices.map((choice) => [choice.key, choice.key]));
  const findRoot = (key: string): string => {
    const parent = parentByChoice.get(key);
    if (!parent || parent === key) return key;
    const root = findRoot(parent);
    parentByChoice.set(key, root);
    return root;
  };
  const joinChoices = (keys: string[]) => {
    const [first, ...rest] = keys;
    if (!first) return;
    const root = findRoot(first);
    for (const key of rest) parentByChoice.set(findRoot(key), root);
  };
  for (const choicesForStop of choicesByCommonStop.values()) {
    if (choicesForStop.size > 1) joinChoices([...choicesForStop]);
  }

  const choicesByDestination = new Map<string, string[]>();
  for (const choice of choices) {
    const destinationKey = normalizeDestination(choice.destination);
    const keys = choicesByDestination.get(destinationKey) || [];
    keys.push(choice.key);
    choicesByDestination.set(destinationKey, keys);
  }
  for (const keys of choicesByDestination.values()) joinChoices(keys);

  const groupsByRoot = new Map<string, TimetableChoice[]>();
  for (const choice of choices) {
    const root = findRoot(choice.key);
    const group = groupsByRoot.get(root) || [];
    group.push(choice);
    groupsByRoot.set(root, group);
  }

  return [...groupsByRoot.values()]
    .map((group) => {
      const choiceKeys = group.map((choice) => choice.key).sort();
      const destinations = [...new Set(group.map((choice) => choice.destination))];
      const routes = [...new Set(group.map((choice) => choice.route))].sort(
        sortByNaturalJapanese,
      );
      return {
        key: JSON.stringify({ directionChoices: choiceKeys }),
        label: destinations.join(' / '),
        routes,
        choiceKeys,
      };
    })
    .sort((a, b) => sortByNaturalJapanese(a.label, b.label));
}

export function getDeparturesForChoice(
  departures: Departure[],
  choiceKey: string,
): Departure[] {
  if (choiceKey === 'all') return departures;
  const directionChoices = getDirectionChoices(choiceKey);
  if (directionChoices) {
    const choiceSet = new Set(directionChoices);
    return departures.filter(({ timetable, timetableObject }) =>
      choiceSet.has(
        JSON.stringify([
          getTimetableDestination(timetable, timetableObject),
          getTimetableRoute(timetable, timetableObject),
          getTimetableDirection(timetable),
        ]),
      ),
    );
  }
  const destination = getDestinationFromChoiceKey(choiceKey);
  if (destination !== null) {
    return departures.filter(
      (departure) => getDepartureDestination(departure) === destination,
    );
  }
  return departures.filter(
    ({ timetable, timetableObject }) =>
      JSON.stringify([
        getTimetableDestination(timetable, timetableObject),
        getTimetableRoute(timetable, timetableObject),
        getTimetableDirection(timetable),
      ]) === choiceKey,
  );
}

function departureForTime(value: string, serviceDate: Date) {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] || 0);
  if (minute > 59 || second > 59 || hour > 47) return null;
  const departure = new Date(serviceDate);
  departure.setHours(hour % 24, minute, second, 0);
  if (hour >= 24) departure.setDate(departure.getDate() + Math.floor(hour / 24));
  return departure;
}

function collectDepartures(
  timetables: BusTimetable[],
  serviceDate: Date,
  stopIds: readonly string[],
  stopNames: ReadonlyMap<string, string>,
) {
  const departures: Departure[] = [];
  const stopIdSet = new Set(stopIds);
  const selectedStopNames = getSelectedStopNames(stopIds, stopNames);
  for (const timetable of timetables) {
    if (endsAtSelectedStop(timetable, stopIdSet, selectedStopNames)) continue;
    for (const entry of timetable['odpt:busTimetableObject'] || []) {
      if (
        stopIdSet.size > 0 &&
        !stopIdSet.has(referenceId(entry['odpt:busstopPole']) || '')
      ) {
        continue;
      }
      const value = entry['odpt:departureTime'];
      if (!value) continue;
      const departure = departureForTime(value, serviceDate);
      if (departure) departures.push({ departure, timetable, timetableObject: entry });
    }
  }
  return departures.sort((a, b) => a.departure.getTime() - b.departure.getTime());
}

function endsAtSelectedStop(
  timetable: BusTimetable,
  stopIds: ReadonlySet<string>,
  selectedStopNames: ReadonlySet<string>,
) {
  if (stopIds.size === 0) return false;
  const terminalStopId = referenceId(
    timetable['odpt:busTimetableObject']?.at(-1)?.['odpt:busstopPole'],
  );
  if (terminalStopId) return stopIds.has(terminalStopId);

  return selectedStopNames.has(normalizeDestination(getTimetableDestination(timetable)));
}

function normalizeDestination(value: string) {
  return value.normalize('NFKC').replace(/\s+/g, '').trim();
}

function getSelectedStopNames(
  stopIds: readonly string[],
  stopNames: ReadonlyMap<string, string>,
) {
  return new Set(
    stopIds
      .map((stopId) => stopNames.get(stopId))
      .filter((name): name is string => Boolean(name))
      .map(normalizeDestination),
  );
}

function serviceTimeSeconds(value: string | undefined) {
  if (!value) return null;
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3] || 0);
  if (hours > 47 || minutes > 59 || seconds > 59) return null;
  return hours * 3600 + minutes * 60 + seconds;
}

function closestScheduledTime(value: string, reference: Date) {
  const seconds = serviceTimeSeconds(value);
  if (seconds === null) return null;
  const referenceDay = new Date(reference);
  referenceDay.setHours(0, 0, 0, 0);
  const candidates = [-1, 0, 1].map((dayOffset) => {
    const candidate = new Date(referenceDay);
    candidate.setDate(candidate.getDate() + dayOffset);
    candidate.setSeconds(candidate.getSeconds() + seconds);
    return candidate;
  });
  return candidates.reduce((closest, candidate) =>
    Math.abs(candidate.getTime() - reference.getTime()) <
    Math.abs(closest.getTime() - reference.getTime())
      ? candidate
      : closest,
  );
}

function isLiveBusFresh(bus: OdptBusRecord, now: Date) {
  const updatedAt = Date.parse(bus['dc:date'] || '');
  const validityGraceMs = 2 * 60_000;
  if (
    !Number.isFinite(updatedAt) ||
    updatedAt > now.getTime() + 60_000 ||
    now.getTime() - updatedAt > 5 * 60_000
  ) {
    return false;
  }
  const validUntil = Date.parse(bus['dct:valid'] || '');
  return !Number.isFinite(validUntil) || validUntil + validityGraceMs >= now.getTime();
}

interface IndexedLiveTimetable {
  timetable: BusTimetable;
  stopIndexes: Map<string, number>;
}

interface LiveTimetableIndex {
  byId: Map<string, IndexedLiveTimetable>;
  byRoutePattern: Map<string, IndexedLiveTimetable[]>;
}

function createLiveTimetableIndex(timetables: BusTimetable[]): LiveTimetableIndex {
  const byId = new Map<string, IndexedLiveTimetable>();
  const byRoutePattern = new Map<string, IndexedLiveTimetable[]>();
  for (const timetable of timetables) {
    const indexed: IndexedLiveTimetable = { timetable, stopIndexes: new Map() };
    const objects = timetable['odpt:busTimetableObject'] || [];
    for (let index = 0; index < objects.length; index += 1) {
      const poleId = referenceId(objects[index]['odpt:busstopPole']);
      if (poleId && !indexed.stopIndexes.has(poleId)) {
        indexed.stopIndexes.set(poleId, index);
      }
    }

    if (timetable['@id']) byId.set(timetable['@id'], indexed);
    const sameAsId = referenceId(timetable['owl:sameAs']);
    if (sameAsId) byId.set(sameAsId, indexed);
    const routePatternId = referenceId(timetable['odpt:busroutePattern']);
    if (routePatternId) {
      const routeTimetables = byRoutePattern.get(routePatternId) || [];
      routeTimetables.push(indexed);
      byRoutePattern.set(routePatternId, routeTimetables);
    }
  }
  return { byId, byRoutePattern };
}

function liveBusTable(
  bus: OdptBusRecord,
  timetableIndex: LiveTimetableIndex,
  observedAt: Date,
): IndexedLiveTimetable | undefined {
  const busTimetableId = referenceId(bus['odpt:busTimetable'] ?? undefined);
  const exact = busTimetableId ? timetableIndex.byId.get(busTimetableId) : undefined;
  if (exact) return exact;

  const routePatternId = referenceId(bus['odpt:busroutePattern']);
  const fromPoleId = referenceId(bus['odpt:fromBusstopPole']);
  if (!routePatternId || !fromPoleId) return undefined;

  let closest: { indexed: IndexedLiveTimetable; difference: number } | undefined;
  for (const indexed of timetableIndex.byRoutePattern.get(routePatternId) || []) {
    const fromIndex = indexed.stopIndexes.get(fromPoleId);
    if (fromIndex === undefined) continue;
    const origin = indexed.timetable['odpt:busTimetableObject']?.[fromIndex];
    const scheduledTime = origin?.['odpt:departureTime'] || origin?.['odpt:arrivalTime'];
    const expectedTime = scheduledTime
      ? closestScheduledTime(scheduledTime, observedAt)
      : null;
    if (!expectedTime) continue;
    const difference = Math.abs(expectedTime.getTime() - observedAt.getTime());
    if (!closest || difference < closest.difference) {
      closest = { indexed, difference };
    }
  }
  return closest && closest.difference <= 45 * 60_000 ? closest.indexed : undefined;
}

function estimateLiveArrival(
  bus: OdptBusRecord,
  indexedTimetable: IndexedLiveTimetable,
  stopIds: ReadonlySet<string>,
  now: Date,
): Departure | null {
  const timetable = indexedTimetable.timetable;
  const fromPoleId = referenceId(bus['odpt:fromBusstopPole']);
  const observedAtValue = bus['odpt:fromBusstopPoleTime'];
  const observedAt = Date.parse(observedAtValue || '');
  if (!fromPoleId || !Number.isFinite(observedAt) || observedAt > now.getTime() + 60_000) {
    return null;
  }

  const objects = timetable['odpt:busTimetableObject'] || [];
  const fromIndex = indexedTimetable.stopIndexes.get(fromPoleId);
  if (fromIndex === undefined) return null;
  const source = objects[fromIndex];
  const sourceSeconds = serviceTimeSeconds(
    source['odpt:departureTime'] || source['odpt:arrivalTime'],
  );
  if (sourceSeconds === null) return null;

  const observedDate = new Date(observedAt);
  let nearest: { index: number; arrival: Date } | null = null;
  for (let index = fromIndex + 1; index < objects.length; index += 1) {
    const item = objects[index];
    if (!stopIds.has(referenceId(item['odpt:busstopPole']) || '')) continue;
    const targetSeconds = serviceTimeSeconds(item['odpt:arrivalTime'] || item['odpt:departureTime']);
    if (targetSeconds === null) continue;
    let remainingSeconds = targetSeconds - sourceSeconds;
    while (remainingSeconds < 0) remainingSeconds += 24 * 60 * 60;
    if (remainingSeconds > 4 * 60 * 60) continue;
    const arrival = new Date(observedDate.getTime() + remainingSeconds * 1000);
    if (
      arrival.getTime() > now.getTime() &&
      (!nearest || arrival.getTime() < nearest.arrival.getTime())
    ) {
      nearest = { index, arrival };
    }
  }
  if (!nearest) return null;

  const timetableObject = { ...objects[nearest.index] };
  return {
    departure: nearest.arrival,
    timetable,
    timetableObject,
    liveBusNumber: String(bus['odpt:busNumber'] || ''),
    liveObservedAt: observedDate,
    liveFromStopId: fromPoleId,
  };
}

export function analyzeLiveArrivals(
  buses: OdptBusRecord[],
  timetables: BusTimetable[],
  options: LiveArrivalOptions,
): LiveArrivalAnalysis {
  const { stopIds, stopNames, now } = options;
  const stopIdSet = new Set(stopIds);
  const normalizedStopNames = new Set(
    stopIds
      .map((stopId) => stopNames.get(stopId))
      .filter((name): name is string => Boolean(name))
      .map(normalizeDestination),
  );
  const timetableIndex = createLiveTimetableIndex(timetables);
  const predictions: Departure[] = [];
  const seenBuses = new Set<string>();
  const diagnostics: LiveArrivalDiagnostics = {
    freshBuses: 0,
    busesWithRoutePattern: 0,
    timetableMatches: 0,
    sourceStopMatches: 0,
    arrivalEstimates: 0,
    excludedTerminals: 0,
  };

  for (const bus of buses) {
    if (!isLiveBusFresh(bus, now)) continue;
    diagnostics.freshBuses += 1;
    const routePatternId = referenceId(bus['odpt:busroutePattern']);
    if (!routePatternId) continue;
    diagnostics.busesWithRoutePattern += 1;
    const observedAtValue = bus['odpt:fromBusstopPoleTime'];
    const observedAtTime = Date.parse(observedAtValue || '');
    if (!Number.isFinite(observedAtTime)) continue;
    const observedAt = new Date(observedAtTime);
    const indexedTimetable = liveBusTable(bus, timetableIndex, observedAt);
    if (!indexedTimetable) continue;
    diagnostics.timetableMatches += 1;
    const timetable = indexedTimetable.timetable;

    const fromPoleId = referenceId(bus['odpt:fromBusstopPole']);
    const sourceIndex = fromPoleId
      ? indexedTimetable.stopIndexes.get(fromPoleId)
      : undefined;
    const sourceObject =
      sourceIndex === undefined
        ? undefined
        : timetable['odpt:busTimetableObject']?.[sourceIndex];
    if (
      sourceObject &&
      serviceTimeSeconds(sourceObject['odpt:departureTime'] || sourceObject['odpt:arrivalTime']) !==
        null
    ) {
      diagnostics.sourceStopMatches += 1;
    }

    const prediction = estimateLiveArrival(bus, indexedTimetable, stopIdSet, now);
    if (!prediction) continue;
    diagnostics.arrivalEstimates += 1;

    const terminalPoleId =
      referenceId(bus['odpt:terminalBusstopPole']) ||
      referenceId(prediction.timetable['odpt:busTimetableObject']?.at(-1)?.['odpt:busstopPole']) ||
      referenceId(prediction.timetableObject['odpt:destinationBusstopPole']);
    const destinationName =
      (terminalPoleId ? stopNames.get(terminalPoleId) : undefined) ||
      referenceLabel(prediction.timetableObject['odpt:destinationSign']);
    const destination = normalizeDestination(
      destinationName || '',
    );
    const endsAtSelectedStop = terminalPoleId
      ? stopIdSet.has(terminalPoleId)
      : Boolean(destination && normalizedStopNames.has(destination));
    if (
      endsAtSelectedStop ||
      /(?:当駅|当停留所|当バス停).*(?:止まり|どまり)|当駅止まり/.test(destination)
    ) {
      diagnostics.excludedTerminals += 1;
      continue;
    }

    const timetableObject = {
      ...prediction.timetableObject,
      'odpt:destinationSign':
        destinationName ||
        prediction.timetableObject['odpt:destinationSign'] ||
        prediction.timetable['dc:title'],
    };
    const busNumber = prediction.liveBusNumber || bus['@id'] || '';
    const uniqueKey = busNumber || `${routePatternId}|${observedAtValue}`;
    if (seenBuses.has(uniqueKey)) continue;
    seenBuses.add(uniqueKey);
    predictions.push({ ...prediction, timetableObject });
  }

  return {
    predictions: predictions.sort(
      (a, b) =>
        a.departure.getTime() - b.departure.getTime() ||
        (a.liveBusNumber || '').localeCompare(b.liveBusNumber || '', 'ja', {
          numeric: true,
        }),
    ),
    diagnostics,
  };
}

export function getLiveArrivalPredictions(
  buses: OdptBusRecord[],
  timetables: BusTimetable[],
  options: LiveArrivalOptions,
): Departure[] {
  return analyzeLiveArrivals(buses, timetables, options).predictions;
}

export function getTimetableDepartures(
  timetables: BusTimetable[],
  serviceDate: Date,
  stopIds: readonly string[] = [],
  stopNames: ReadonlyMap<string, string> = new Map(),
): Departure[] {
  return collectDepartures(timetables, serviceDate, stopIds, stopNames);
}

export function getUpcomingTimetableDepartures(
  departures: Departure[],
  now: Date,
  limit = 3,
): Departure[] {
  if (limit <= 0) return [];
  const candidates: Departure[] = [];
  for (const departure of departures) {
    if (departure.departure >= now) {
      candidates.push(departure);
      continue;
    }
    if (now.getHours() < 22 || departure.departure.getHours() >= 6) continue;
    const tomorrow = new Date(departure.departure);
    tomorrow.setDate(tomorrow.getDate() + 1);
    candidates.push({ ...departure, departure: tomorrow });
  }
  return candidates
    .sort((a, b) => a.departure.getTime() - b.departure.getTime())
    .slice(0, limit);
}

export function getDepartureItinerary(
  departure: Departure,
  stopNames: ReadonlyMap<string, string>,
): ItineraryStop[] {
  const objects = departure.timetable['odpt:busTimetableObject'] || [];
  const selectedStopId = referenceId(departure.timetableObject['odpt:busstopPole']);
  const selectedIndex = objects.findIndex(
    (item) => referenceId(item['odpt:busstopPole']) === selectedStopId,
  );
  if (selectedIndex < 0) return [];

  const liveFromIndex = departure.liveFromStopId
    ? objects.findIndex(
        (item) => referenceId(item['odpt:busstopPole']) === departure.liveFromStopId,
      )
    : -1;
  const includeLiveSource =
    Boolean(departure.liveObservedAt) &&
    liveFromIndex >= 0 &&
    liveFromIndex < selectedIndex;
  const sourceSeconds = includeLiveSource
    ? serviceTimeSeconds(
      objects[liveFromIndex]['odpt:departureTime'] ||
        objects[liveFromIndex]['odpt:arrivalTime'],
    )
    : null;
  const selectedSeconds = serviceTimeSeconds(
    objects[selectedIndex]['odpt:arrivalTime'] ||
      objects[selectedIndex]['odpt:departureTime'],
  );
  const itinerary: ItineraryStop[] = [];

  for (let index = 0; index < objects.length; index += 1) {
    const item = objects[index];
    const stopId = referenceId(item['odpt:busstopPole']);
    if (!stopId) continue;

    let time: Date | null = null;
    let timeLabel = item['odpt:arrivalTime'] ? '到着予定' : '発車予定';
    if (includeLiveSource && index === liveFromIndex) {
      time = departure.liveObservedAt || null;
      timeLabel = '通過実績';
    } else if (index === selectedIndex) {
      time = departure.departure;
      timeLabel = departure.liveObservedAt ? '到着予測' : '発車予定';
    } else {
      const itemSeconds = serviceTimeSeconds(
        item['odpt:arrivalTime'] || item['odpt:departureTime'],
      );
      const useLiveSourceAnchor =
        includeLiveSource && index > liveFromIndex && index < selectedIndex;
      const anchorIndex = useLiveSourceAnchor ? liveFromIndex : selectedIndex;
      const anchorSeconds =
        useLiveSourceAnchor
          ? sourceSeconds
          : selectedSeconds;
      const anchorTime =
        useLiveSourceAnchor
          ? departure.liveObservedAt
          : departure.departure;
      if (itemSeconds !== null && anchorSeconds !== null && anchorTime) {
        let offsetSeconds = itemSeconds - anchorSeconds;
        if (index < anchorIndex) {
          while (offsetSeconds >= 0) offsetSeconds -= 24 * 60 * 60;
        } else {
          while (offsetSeconds < 0) offsetSeconds += 24 * 60 * 60;
        }
        if (Math.abs(offsetSeconds) <= 4 * 60 * 60) {
          time = new Date(anchorTime.getTime() + offsetSeconds * 1000);
        }
      }
    }

    itinerary.push({
      id: `${stopId}-${index}`,
      stopId,
      name:
        stopNames.get(stopId) ||
        stopId.split(/[.:/]/).filter(Boolean).pop()?.replace(/_/g, ' ') ||
        '名称不明のバス停',
      time,
      timeLabel,
      isSelectedStop: index === selectedIndex,
    });
  }
  return itinerary;
}
