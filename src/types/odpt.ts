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
  'geo:lat'?: number | string;
  'geo:long'?: number | string;
}

export interface OdptBusstopPoleTimetableObject {
  'odpt:arrivalTime'?: string;
  'odpt:departureTime'?: string;
  'odpt:destinationSign'?: OdptReference;
  'odpt:destinationBusstopPole'?: OdptReference;
  'odpt:busroutePattern'?: OdptReference;
  'odpt:busroute'?: OdptReference;
  'odpt:isNonStepBus'?: boolean;
  'odpt:isMidnight'?: boolean;
}

export interface OdptBusstopPoleTimetableRecord {
  '@id'?: string;
  'owl:sameAs'?: OdptReference;
  'dc:title'?: string;
  'odpt:operator'?: OdptReference | OdptReference[];
  'odpt:busstopPole'?: OdptReference | OdptReference[];
  'odpt:calendar'?: OdptCalendar | string | OdptReference;
  'odpt:busroute'?: OdptReference;
  'odpt:busroutePattern'?: OdptReference;
  'odpt:busDirection'?: string;
  'odpt:busstopPoleTimetableObject'?: OdptBusstopPoleTimetableObject[];
}
