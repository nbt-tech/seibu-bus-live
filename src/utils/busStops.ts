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

export function groupBusStops(stops: BusStop[]): BusStopGroup[] {
  const groupsByName = new Map<string, BusStop[][]>();

  for (const stop of stops) {
    const nameKey = stop.name.normalize('NFKC').trim().replace(/\s+/g, '') || stop.id;
    const groups = groupsByName.get(nameKey) ?? [];
    const matchingGroup = groups.find((group) => {
      const center = group.reduce(
        (point, pole) => ({
          latitude: point.latitude + pole.latitude / group.length,
          longitude: point.longitude + pole.longitude / group.length,
        }),
        { latitude: 0, longitude: 0 },
      );
      return (
        distanceInMeters(center, { latitude: stop.latitude, longitude: stop.longitude }) <=
        SAME_STOP_RADIUS_METERS
      );
    });

    if (matchingGroup) {
      matchingGroup.push(stop);
    } else {
      groups.push([stop]);
      groupsByName.set(nameKey, groups);
    }
  }

  return [...groupsByName.values()]
    .flat()
    .map((poles) => {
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
