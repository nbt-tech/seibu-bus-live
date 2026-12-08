import type { BusStop } from '../services/odpt';
import { distanceInMeters } from './distance';

const SAME_STOP_RADIUS_METERS = 250;

export interface BusStopGroup {
  id: string;
  name: string;
  kana: string;
  latitude: number;
  longitude: number;
  poleIds: string[];
  routePatternIds: string[];
  poles: BusStop[];
}

interface StopGroupAccumulator {
  poles: BusStop[];
  latitudeSum: number;
  longitudeSum: number;
}

export function groupBusStops(stops: BusStop[]): BusStopGroup[] {
  const groupsByName = new Map<string, StopGroupAccumulator[]>();

  for (const stop of stops) {
    const nameKey = stop.name.normalize('NFKC').trim().replace(/\s+/g, '') || stop.id;
    const groups = groupsByName.get(nameKey) ?? [];
    const matchingGroup = groups.find((group) => {
      return (
        distanceInMeters(
          {
            latitude: group.latitudeSum / group.poles.length,
            longitude: group.longitudeSum / group.poles.length,
          },
          { latitude: stop.latitude, longitude: stop.longitude },
        ) <=
        SAME_STOP_RADIUS_METERS
      );
    });

    if (matchingGroup) {
      matchingGroup.poles.push(stop);
      matchingGroup.latitudeSum += stop.latitude;
      matchingGroup.longitudeSum += stop.longitude;
    } else {
      groups.push({
        poles: [stop],
        latitudeSum: stop.latitude,
        longitudeSum: stop.longitude,
      });
      groupsByName.set(nameKey, groups);
    }
  }

  return [...groupsByName.values()]
    .flat()
    .map(({ poles }) => {
      const sortedPoles = [...poles].sort((a, b) => a.id.localeCompare(b.id));
      return {
        id: sortedPoles[0].id,
        name: poles.find((pole) => pole.name.trim())?.name.trim() || '',
        kana: poles.find((pole) => pole.kana.trim())?.kana.trim() || '',
        latitude: poles.reduce((sum, pole) => sum + pole.latitude, 0) / poles.length,
        longitude: poles.reduce((sum, pole) => sum + pole.longitude, 0) / poles.length,
        poleIds: sortedPoles.map((pole) => pole.id),
        routePatternIds: [...new Set(poles.flatMap((pole) => pole.routePatternIds))],
        poles: sortedPoles,
      };
    });
}
