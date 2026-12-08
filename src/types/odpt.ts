export type OdptCalendar =
  | 'odpt.Calendar:Weekday'
  | 'odpt.Calendar:Saturday'
  | 'odpt.Calendar:Holiday';

export type OdptReference =
  | string
  | {
      '@id'?: string;
      'dc:title'?: string;
      'odpt:busstopPoleTitle'?: string;
      'odpt:busstopPoleTitleKana'?: string;
      'odpt:busrouteTitle'?: string;
      'odpt:busroutePatternTitle'?: string;
      'odpt:destinationSign'?: string;
    };

export type OdptIdentifier = string | { '@id'?: string };

export interface OdptBusStopRecord {
  '@id'?: string;
  'dc:title'?: string;
  'dc:identifier'?: OdptIdentifier | OdptIdentifier[];
  'owl:sameAs'?: OdptIdentifier | OdptIdentifier[];
  'odpt:busstopPoleTitle'?: string;
  'odpt:busstopPoleTitleKana'?: string;
  'odpt:busstopPoleName'?: string;
  'odpt:busstopPoleNameKana'?: string;
  'odpt:operator'?: OdptReference | OdptReference[];
  'odpt:busroutePattern'?: OdptReference | OdptReference[];
  'geo:lat'?: number | string;
  'geo:long'?: number | string;
}

export interface OdptBusRecord {
  '@id'?: string;
  'dc:date'?: string;
  'dct:valid'?: string;
  'odpt:operator'?: OdptReference;
  'odpt:busNumber'?: string | number;
  'odpt:busTimetable'?: OdptReference | null;
  'odpt:busroute'?: OdptReference;
  'odpt:busroutePattern'?: OdptReference;
  'odpt:fromBusstopPole'?: OdptReference;
  'odpt:fromBusstopPoleTime'?: string;
  'odpt:toBusstopPole'?: OdptReference;
  'odpt:terminalBusstopPole'?: OdptReference;
}

export interface OdptBusTimetableObject {
  'odpt:note'?: string;
  'odpt:index'?: number;
  'odpt:canGetOn'?: boolean;
  'odpt:canGetOff'?: boolean;
  'odpt:arrivalTime'?: string;
  'odpt:departureTime'?: string;
  'odpt:destinationSign'?: OdptReference;
  'odpt:destinationBusstopPole'?: OdptReference;
  'odpt:busstopPole'?: OdptReference;
  'odpt:busroutePattern'?: OdptReference;
  'odpt:busroute'?: OdptReference;
  'odpt:isNonStepBus'?: boolean;
  'odpt:isMidnight'?: boolean;
}

export interface OdptBusTimetableRecord {
  '@id'?: string;
  'owl:sameAs'?: OdptReference;
  'dc:title'?: string;
  'odpt:operator'?: OdptReference | OdptReference[];
  'odpt:calendar'?: OdptCalendar | string | OdptReference;
  'odpt:busroutePattern'?: OdptReference;
  'odpt:busroute'?: OdptReference;
  'odpt:busDirection'?: string;
  'odpt:busTimetableObject'?: OdptBusTimetableObject[];
}
