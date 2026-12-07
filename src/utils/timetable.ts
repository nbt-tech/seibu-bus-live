import type { BusTimetable } from '../services/odpt';
import type { OdptCalendar, OdptReference } from '../types/odpt';

export interface Departure {
  departure: Date;
  timetable: BusTimetable;
}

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
    return readable?.replace(/[_-]/g, ' ');
  }
  return (
    reference['odpt:destinationSign'] ||
    reference['odpt:busroutePatternTitle'] ||
    reference['odpt:busrouteTitle'] ||
    reference['odpt:busstopPoleTitle'] ||
    reference['odpt:busstopPoleTitleKana'] ||
    reference['dc:title'] ||
    reference['@id']?.split(/[.:/]/).filter(Boolean).pop()?.replace(/[_-]/g, ' ')
  );
}

export function getTimetableDestination(timetable: BusTimetable) {
  const firstWithDestination = timetable['odpt:busTimetableObject']?.find(
    (item) => item['odpt:destinationSign'],
  );
  return (
    referenceLabel(firstWithDestination?.['odpt:destinationSign']) ||
    timetable['odpt:busDirection'] ||
    '行き先情報なし'
  );
}

export function getTimetableRoute(timetable: BusTimetable) {
  const firstObject = timetable['odpt:busTimetableObject']?.[0];
  return (
    referenceLabel(timetable['odpt:busroutePattern']) ||
    referenceLabel(firstObject?.['odpt:busroutePattern']) ||
    referenceLabel(timetable['odpt:busroute']) ||
    referenceLabel(firstObject?.['odpt:busroute']) ||
    '系統情報なし'
  );
}

function departureForTime(value: string, now: Date) {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] || 0);
  if (minute > 59 || second > 59 || hour > 47) return null;
  const departure = new Date(now);
  departure.setHours(hour % 24, minute, second, 0);
  if (hour >= 24) departure.setDate(departure.getDate() + Math.floor(hour / 24));
  if (departure.getTime() < now.getTime()) return null;
  return departure;
}

export function getNextDepartures(
  timetables: BusTimetable[],
  now: Date,
  limit = 4,
): Departure[] {
  const departures: Departure[] = [];
  for (const timetable of timetables) {
    for (const entry of timetable['odpt:busTimetableObject'] || []) {
      const value = entry['odpt:departureTime'];
      if (!value) continue;
      const departure = departureForTime(value, now);
      if (departure) departures.push({ departure, timetable });
    }
  }
  return departures.sort((a, b) => a.departure.getTime() - b.departure.getTime()).slice(0, limit);
}
