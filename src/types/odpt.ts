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

export interface OdptBusTimetableObject {
  'odpt:departureTime'?: string;
  'odpt:destinationSign'?: OdptReference;
  'odpt:busroutePattern'?: OdptReference;
  'odpt:busroute'?: OdptReference;
}

export interface OdptBusTimetableRecord {
  '@id': string;
  'odpt:operator'?: OdptReference | OdptReference[];
  'odpt:busstopPole'?: OdptReference | OdptReference[];
  'odpt:calendar'?: OdptCalendar | string | OdptReference;
  'odpt:busroute'?: OdptReference;
  'odpt:busroutePattern'?: OdptReference;
  'odpt:busDirection'?: string;
  'odpt:busTimetableObject'?: OdptBusTimetableObject[];
}
