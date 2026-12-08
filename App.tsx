import { StatusBar } from 'expo-status-bar';
import * as Location from 'expo-location';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Alert,
  Dimensions,
  FlatList,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  RefreshControl,
  SafeAreaView,
  Share,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  getBusTimetablesForStops,
  getBusStops,
  getLiveBuses,
  type BusStop,
  type BusTimetable,
} from './src/services/odpt';
import {
  CALENDAR_OPTIONS,
  analyzeLiveArrivals,
  getCalendarForDate,
  getDepartureDestination,
  getDepartureItinerary,
  getDepartureRoute,
  getDeparturesForChoice,
  getDestinationFromChoiceKey,
  getTimetableDirectionGroups,
  getTimetableChoices,
  getTimetableDepartures,
  getUpcomingTimetableDepartures,
  getTimetableDirection,
  type Departure,
  type ItineraryStop,
  type TimetableChoice,
  type TimetableDirectionGroup,
} from './src/utils/timetable';
import { distanceInMeters } from './src/utils/distance';
import { groupBusStops, type BusStopGroup } from './src/utils/busStops';
import type { OdptBusRecord, OdptCalendar, OdptReference } from './src/types/odpt';
import * as LiveActivity from './modules/live-activity';
import {
  exportDiagnosticLog,
  flushDiagnosticLog,
  recordDiagnostic,
} from './src/services/diagnostics';

const FAVORITES_KEY = '@seibu-bus-live/favorites';
const WALKING_METERS_PER_MINUTE = 80;
const COLORS = {
  ink: '#173A30',
  green: '#17634B',
  lime: '#D5F077',
  paper: '#F6F7F1',
  white: '#FFFFFF',
  muted: '#77827C',
  line: '#E4E9E3',
  orange: '#E98340',
  red: '#A9443A',
};
const TIMETABLE_COLORS = [
  '#17634B',
  '#557A95',
  '#B76B42',
  '#806A98',
  '#71864F',
  '#A95C55',
  '#9A812E',
  '#4E817F',
];
const TIMETABLE_EXPLICIT_DESTINATION_MARKS: Record<string, string> = {
  吉祥寺: '吉',
  吉祥寺駅: '吉',
  都民農園セコニック: 'セ',
  大泉学園駅北口: '泉',
};

type Coordinates = { latitude: number; longitude: number };

interface TimetableLegendItem {
  key: string;
  destination: string;
  route: string;
  mark: string;
  label: string;
  count: number;
  color: string;
}

interface TimetableHourGroup {
  key: string;
  date: Date;
  hour: number;
  departures: Departure[];
}

function stopName(stop: Pick<BusStop, 'name'>) {
  return stop.name || '名称不明のバス停';
}

function formatDistance(meters: number) {
  const roundedMeters = Math.round(meters / 10) * 10;
  const minutes = Math.max(1, Math.round(meters / WALKING_METERS_PER_MINUTE));
  return `約${roundedMeters}m / 徒歩約${minutes}分`;
}

function formatCountdown(milliseconds: number) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(seconds / 60);
  return `${minutes}分${String(seconds % 60).padStart(2, '0')}秒`;
}

function getTimetableServiceKey(departure: Departure) {
  return JSON.stringify([
    getDepartureDestination(departure),
    getDepartureRoute(departure),
  ]);
}

function getExplicitTimetableDestinationMark(sign: OdptReference | undefined) {
  const labels =
    typeof sign === 'string'
      ? [sign.trim(), sign.split(/[.:/]/).filter(Boolean).at(-1)?.trim()]
      : [sign?.['odpt:destinationSign']?.trim()];
  return labels.find((label) => label && Array.from(label).length === 1);
}

function shortenTimetableDestination(destination: string) {
  const withoutParenthetical = destination.replace(/[（(].*?[）)]/g, '');
  return withoutParenthetical.length > 6
    ? `${withoutParenthetical.slice(0, 6)}…`
    : withoutParenthetical;
}

function getTimetableDestinationMark(destination: string, officialMark?: string) {
  const name = destination
    .replace(/[（(].*?[）)]/g, '')
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .replace(/(行き?|方面)$/u, '')
    .trim();
  if (!name) return '？';

  if (TIMETABLE_EXPLICIT_DESTINATION_MARKS[name]) {
    return TIMETABLE_EXPLICIT_DESTINATION_MARKS[name];
  }
  if (officialMark) return officialMark;

  if (name.includes('車庫')) return '車';
  if (name.includes('営業所')) return '営';

  const exitDirection = name.match(/[北南東西]口/);
  if (exitDirection) return exitDirection[0][0];

  if (name.includes('福祉')) return '福';
  if (name.includes('農園')) return '園';
  if (name.includes('栄')) return '栄';
  if (name.includes('センター')) return 'セ';
  if (name.includes('入口')) return '入';

  const stationName = name.split('駅')[0];
  if (stationName && stationName !== name) {
    return Array.from(stationName).at(-1) || '駅';
  }

  const coreName = name.replace(/(入口|出口|方面|行|前)$/u, '');
  return Array.from(coreName).at(-1) || Array.from(name)[0] || '？';
}

function groupDeparturesByHour(departures: Departure[]): TimetableHourGroup[] {
  const groups = new Map<string, TimetableHourGroup>();
  for (const departure of departures) {
    const date = new Date(departure.departure);
    date.setHours(0, 0, 0, 0);
    const hour = departure.departure.getHours();
    const key = `${date.getTime()}-${hour}`;
    const group = groups.get(key) || { key, date, hour, departures: [] };
    group.departures.push(departure);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function isDuplicateTimetablePrediction(prediction: Departure, scheduled: Departure) {
  const sameRoute =
    getDepartureRoute(prediction).normalize('NFKC') ===
    getDepartureRoute(scheduled).normalize('NFKC');
  const sameDestination =
    getDepartureDestination(prediction).normalize('NFKC') ===
    getDepartureDestination(scheduled).normalize('NFKC');
  return (
    sameRoute &&
    sameDestination &&
    Math.abs(prediction.departure.getTime() - scheduled.departure.getTime()) <= 5 * 60_000
  );
}

function isRealtimeScheduleDuplicate(left: Departure, right: Departure) {
  return Boolean(left.liveObservedAt) !== Boolean(right.liveObservedAt) &&
    isDuplicateTimetablePrediction(left, right);
}

export default function App() {
  const [stops, setStops] = useState<BusStop[]>([]);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [location, setLocation] = useState<Coordinates | null>(null);
  const [locationMessage, setLocationMessage] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [loadingStops, setLoadingStops] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const loadStopsRequestRef = useRef<Promise<void> | null>(null);
  const locationLoadRequestRef = useRef<
    Promise<{ location: Coordinates | null; message: string | null }> | null
  >(null);
  const [selectedStop, setSelectedStop] = useState<BusStopGroup | null>(null);
  const [selectedDeparture, setSelectedDeparture] = useState<Departure | null>(null);
  const timetableListRef = useRef<FlatList<Departure | TimetableHourGroup> | null>(null);
  const [refreshingSelectedStop, setRefreshingSelectedStop] = useState(false);
  const selectedStopRef = useRef(selectedStop);
  const refreshRequestRef = useRef(0);
  const selectedStopRefreshRef = useRef<{
    stopId: string;
    requestId: number;
    promise: Promise<void>;
  } | null>(null);
  const [selectedCalendar, setSelectedCalendar] = useState<OdptCalendar>(() =>
    getCalendarForDate(new Date()),
  );
  const [selectedRouteKey, setSelectedRouteKey] = useState('all');
  const [selectedView, setSelectedView] = useState<'next' | 'timetable'>('next');
  const [routeChooserVisible, setRouteChooserVisible] = useState(false);
  const routeChooserOpenRef = useRef(false);
  const [routeChooserMode, setRouteChooserMode] = useState<'direction' | 'route'>('direction');
  const [liveActivityBusy, setLiveActivityBusy] = useState(false);
  const liveActivityOperationRef = useRef(false);
  const diagnosticsExportInFlightRef = useRef(false);
  const [timetables, setTimetables] = useState<BusTimetable[]>([]);
  const [loadingTimetable, setLoadingTimetable] = useState(false);
  const [timetableError, setTimetableError] = useState<string | null>(null);
  const [liveBuses, setLiveBuses] = useState<OdptBusRecord[]>([]);
  const [loadingLiveBuses, setLoadingLiveBuses] = useState(false);
  const [liveBusError, setLiveBusError] = useState<string | null>(null);
  const [liveBusUpdatedAt, setLiveBusUpdatedAt] = useState<Date | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [liveActivityActive, setLiveActivityActive] = useState(false);
  const [liveActivityDepartureTimestamp, setLiveActivityDepartureTimestamp] = useState<
    number | null
  >(null);
  const mainModalTranslation = useRef(new Animated.ValueXY()).current;
  const routeModalTranslation = useRef(new Animated.ValueXY()).current;
  const [mainModalHeight, setMainModalHeight] = useState(0);
  const [routeModalHeight, setRouteModalHeight] = useState(0);
  const { width: windowWidth, height: windowHeight } = Dimensions.get('window');
  const mainDismissDistance = mainModalHeight || windowHeight;
  const routeDismissDistance = routeModalHeight || windowHeight;
  const serviceCalendar = getCalendarForDate(now);
  const isCurrentCalendar = selectedCalendar === serviceCalendar;
  const activeView = isCurrentCalendar ? selectedView : 'timetable';

  useEffect(() => {
    selectedStopRef.current = selectedStop;
    refreshRequestRef.current += 1;
    selectedStopRefreshRef.current = null;
    setRefreshingSelectedStop(false);
  }, [selectedCalendar, selectedStop]);

  const loadStops = useCallback((force = false) => {
    if (loadStopsRequestRef.current) return loadStopsRequestRef.current;
    setLoadError(null);
    setLoadingStops(true);
    const startedAt = Date.now();
    recordDiagnostic('stops.load.started', { force });
    const request = (async () => {
      try {
        const items = await getBusStops(force);
        setStops(items);
        recordDiagnostic('stops.load.succeeded', {
          count: items.length,
          force,
          durationMs: Date.now() - startedAt,
        });
      } catch (error) {
        setLoadError(error instanceof Error ? error.message : 'バス停を取得できませんでした');
        recordDiagnostic('stops.load.failed', { error });
      } finally {
        setLoadingStops(false);
        setRefreshing(false);
        loadStopsRequestRef.current = null;
      }
    })();
    loadStopsRequestRef.current = request;
    return request;
  }, []);

  const refreshSelectedStop = useCallback(() => {
    if (!selectedStop) return Promise.resolve();
    const stop = selectedStop;
    const activeRequest = selectedStopRefreshRef.current;
    if (activeRequest?.stopId === stop.id) return activeRequest.promise;
    const requestId = ++refreshRequestRef.current;
    setRefreshingSelectedStop(true);

    const request = (async () => {
      try {
        const liveBusRequest = isCurrentCalendar
          ? getLiveBuses(true)
          : Promise.resolve(null);
        const [timetableResult, liveBusResult] = await Promise.allSettled([
          getBusTimetablesForStops(
            stop.poleIds,
            stop.routePatternIds,
            selectedCalendar,
            true,
          ),
          liveBusRequest,
        ]);
        if (
          selectedStopRef.current?.id !== stop.id ||
          refreshRequestRef.current !== requestId
        ) {
          return;
        }

        if (timetableResult.status === 'fulfilled') {
          setTimetables(timetableResult.value);
          setTimetableError(null);
          recordDiagnostic('timetable.refresh.succeeded', {
            stop: stopName(stop),
            count: timetableResult.value.length,
          });
        } else {
          recordDiagnostic('timetable.refresh.failed', {
            stop: stopName(stop),
            error: timetableResult.reason,
          });
          setTimetableError(
            timetableResult.reason instanceof Error
              ? timetableResult.reason.message
              : '時刻表を取得できませんでした',
          );
        }

        if (liveBusResult.status === 'fulfilled') {
          if (liveBusResult.value) {
            setLiveBuses(liveBusResult.value);
            setLiveBusUpdatedAt(new Date());
            setLiveBusError(null);
            recordDiagnostic('live_buses.refresh.succeeded', {
              stop: stopName(stop),
              count: liveBusResult.value.length,
            });
          }
        } else {
          recordDiagnostic('live_buses.refresh.failed', {
            stop: stopName(stop),
            error: liveBusResult.reason,
          });
          setLiveBusError(
            liveBusResult.reason instanceof Error
              ? liveBusResult.reason.message
              : 'リアルタイム運行情報を取得できませんでした',
          );
        }
      } finally {
        if (refreshRequestRef.current === requestId) {
          setRefreshingSelectedStop(false);
          if (selectedStopRefreshRef.current?.requestId === requestId) {
            selectedStopRefreshRef.current = null;
          }
        }
      }
    })();
    selectedStopRefreshRef.current = { stopId: stop.id, requestId, promise: request };
    return request;
  }, [isCurrentCalendar, selectedCalendar, selectedStop]);

  useEffect(() => {
    void loadStops();
    void AsyncStorage.getItem(FAVORITES_KEY)
      .then((value) => {
        if (!value) return;
        const parsed: unknown = JSON.parse(value);
        if (Array.isArray(parsed) && parsed.every((id) => typeof id === 'string')) {
          setFavorites(parsed);
        }
      })
      .catch((error: unknown) => {
        recordDiagnostic('favorites.load.failed', { error });
        console.warn('お気に入りを読み込めませんでした', error);
      });

    let active = true;
    const locationRequest =
      locationLoadRequestRef.current ||
      (async () => {
        const permission = await Location.requestForegroundPermissionsAsync();
        if (permission.status !== 'granted') {
          recordDiagnostic('location.permission_denied', { status: permission.status });
          return { location: null, message: '位置情報なし' };
        }

        let lastKnown: Coordinates | null = null;
        try {
          const cached = await Location.getLastKnownPositionAsync({
            maxAge: 5 * 60 * 1000,
            requiredAccuracy: 1000,
          });
          if (cached) {
            lastKnown = {
              latitude: cached.coords.latitude,
              longitude: cached.coords.longitude,
            };
          }
        } catch (error) {
          recordDiagnostic('location.last_known.failed', { error });
        }

        try {
          let timeout: ReturnType<typeof setTimeout> | undefined;
          const current = await Promise.race([
            Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
            new Promise<never>((_, reject) => {
              timeout = setTimeout(
                () => reject(new Error('現在地の取得がタイムアウトしました')),
                12_000,
              );
            }),
          ]).finally(() => {
            if (timeout) clearTimeout(timeout);
          });
          return {
            location: {
              latitude: current.coords.latitude,
              longitude: current.coords.longitude,
            },
            message: null,
          };
        } catch (error) {
          recordDiagnostic(lastKnown ? 'location.refresh.failed' : 'location.load.failed', {
            error,
          });
          if (lastKnown) return { location: lastKnown, message: null };
          return { location: null, message: '現在地を取得できません' };
        }
      })();
    locationLoadRequestRef.current = locationRequest;
    void locationRequest
      .then((result) => {
        if (!active) return;
        setLocation(result.location);
        setLocationMessage(result.message);
      })
      .catch((error: unknown) => {
        if (!active) return;
        setLocationMessage('現在地を取得できません');
        recordDiagnostic('location.load.failed', { error });
      })
      .finally(() => {
        if (locationLoadRequestRef.current === locationRequest) {
          locationLoadRequestRef.current = null;
        }
      });

    return () => {
      active = false;
    };
  }, [loadStops]);

  useEffect(() => {
    if (stops.length === 0 || favorites.length === 0) return;

    const canonicalIdsByAlias = new Map<string, string>();
    for (const stop of stops) {
      for (const alias of stop.idAliases) canonicalIdsByAlias.set(alias, stop.id);
    }

    const migratedFavorites = [
      ...new Set(favorites.map((id) => canonicalIdsByAlias.get(id) ?? id)),
    ];
    if (
      migratedFavorites.length === favorites.length &&
      migratedFavorites.every((id, index) => id === favorites[index])
    ) {
      return;
    }

    setFavorites(migratedFavorites);
    void AsyncStorage.setItem(FAVORITES_KEY, JSON.stringify(migratedFavorites)).catch(
      (error: unknown) => {
        console.warn('お気に入りIDを更新できませんでした', error);
      },
    );
  }, [favorites, stops]);

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    recordDiagnostic('app.started');
  }, []);

  useEffect(() => {
    if (!selectedStop) {
      setTimetables([]);
      setTimetableError(null);
      return;
    }
    let active = true;
    setLoadingTimetable(true);
    setTimetableError(null);
    setTimetables([]);
    const startedAt = Date.now();
    recordDiagnostic('timetable.load.started', {
      stop: stopName(selectedStop),
      calendar: selectedCalendar,
    });
    void getBusTimetablesForStops(
      selectedStop.poleIds,
      selectedStop.routePatternIds,
      selectedCalendar,
    )
      .then((items) => {
        if (active) {
          setTimetables(items);
          recordDiagnostic('timetable.load.succeeded', {
            stop: stopName(selectedStop),
            count: items.length,
            durationMs: Date.now() - startedAt,
          });
        }
      })
      .catch((error: unknown) => {
        if (active) {
          recordDiagnostic('timetable.load.failed', {
            stop: stopName(selectedStop),
            error,
          });
          setTimetableError(
            error instanceof Error ? error.message : '時刻表を取得できませんでした',
          );
        }
      })
      .finally(() => {
        if (active) setLoadingTimetable(false);
      });
    return () => {
      active = false;
    };
  }, [selectedStop, selectedCalendar]);

  useEffect(() => {
    let active = true;
    let hasLoaded = false;
    let requestInFlight = false;
    let timer: ReturnType<typeof setInterval> | undefined;

    setLiveBuses([]);
    setLiveBusError(null);
    setLiveBusUpdatedAt(null);
    if (!selectedStop || !isCurrentCalendar) {
      setLoadingLiveBuses(false);
      return () => {
        active = false;
      };
    }

    const refreshLiveBuses = async () => {
      if (requestInFlight) return;
      requestInFlight = true;
      const startedAt = Date.now();
      if (!hasLoaded) setLoadingLiveBuses(true);
      try {
        const items = await getLiveBuses();
        if (!active) return;
        setLiveBuses(items);
        setLiveBusUpdatedAt(new Date());
        setLiveBusError(null);
        recordDiagnostic('live_buses.refresh.succeeded', {
          stop: stopName(selectedStop),
          count: items.length,
          durationMs: Date.now() - startedAt,
        });
      } catch (error) {
        if (active) {
          recordDiagnostic('live_buses.refresh.failed', {
            stop: stopName(selectedStop),
            error,
          });
          setLiveBusError(
            error instanceof Error ? error.message : 'リアルタイム運行情報を取得できませんでした',
          );
        }
      } finally {
        hasLoaded = true;
        requestInFlight = false;
        if (active) setLoadingLiveBuses(false);
      }
    };

    void refreshLiveBuses();
    timer = setInterval(() => void refreshLiveBuses(), 30_000);
    return () => {
      active = false;
      if (timer) clearInterval(timer);
    };
  }, [isCurrentCalendar, selectedStop]);

  const stopGroups = useMemo(() => {
    const startedAt = Date.now();
    const groups = groupBusStops(stops);
    const durationMs = Date.now() - startedAt;
    if (durationMs >= 50) {
      recordDiagnostic('stops.grouping.slow', {
        stopCount: stops.length,
        groupCount: groups.length,
        durationMs,
      });
    }
    return groups;
  }, [stops]);
  const favoriteStops = useMemo(
    () => {
      const favoriteOrder = new Map(favorites.map((id, index) => [id, index]));
      return stopGroups
        .filter((group) => group.poleIds.some((id) => favoriteOrder.has(id)))
        .sort((a, b) => {
          const aOrder = Math.min(...a.poleIds.map((id) => favoriteOrder.get(id) ?? Infinity));
          const bOrder = Math.min(...b.poleIds.map((id) => favoriteOrder.get(id) ?? Infinity));
          return aOrder - bOrder;
        });
    },
    [favorites, stopGroups],
  );
  const searchableStops = useMemo(
    () =>
      stopGroups.map((stop) => ({
        stop,
        searchText: `${stop.name} ${stop.kana} ${stop.poleIds.join(' ')}`.toLocaleLowerCase(),
      })),
    [stopGroups],
  );
  const stopsByDistance = useMemo(() => {
    if (!location) return stopGroups;
    return stopGroups
      .map((stop) => ({
        stop,
        distance: Math.min(
          ...stop.poles.map((pole) =>
            distanceInMeters(location, {
              latitude: pole.latitude,
              longitude: pole.longitude,
            }),
          ),
        ),
      }))
      .sort((a, b) => a.distance - b.distance)
      .map(({ stop }) => stop);
  }, [location, stopGroups]);
  const orderedStops = useMemo(() => {
    const normalizedQuery = search.trim().toLocaleLowerCase();
    if (!normalizedQuery) return stopsByDistance;
    const matchingStopIds = new Set(
      searchableStops
        .filter(({ searchText }) => searchText.includes(normalizedQuery))
        .map(({ stop }) => stop.id),
    );
    return stopsByDistance.filter((stop) => matchingStopIds.has(stop.id));
  }, [search, searchableStops, stopsByDistance]);

  const stopNamesByPoleId = useMemo(
    () => {
      const names = new Map<string, string>();
      for (const stop of stops) {
        names.set(stop.id, stop.name);
        for (const alias of stop.idAliases) names.set(alias, stop.name);
      }
      return names;
    },
    [stops],
  );
  const selectedStopPoleIds = useMemo(
    () =>
      selectedStop
        ? [
            ...selectedStop.poleIds,
            ...selectedStop.poles.flatMap((pole) => pole.idAliases),
          ]
        : [],
    [selectedStop],
  );
  const timetableChoices = useMemo(
    () => getTimetableChoices(timetables, selectedStopPoleIds, stopNamesByPoleId),
    [selectedStopPoleIds, stopNamesByPoleId, timetables],
  );
  const timetableDirectionGroups = useMemo(
    () =>
      getTimetableDirectionGroups(
        timetables,
        selectedStopPoleIds,
        stopNamesByPoleId,
      ),
    [selectedStopPoleIds, stopNamesByPoleId, timetables],
  );
  const serviceYear = now.getFullYear();
  const serviceMonth = now.getMonth();
  const serviceDay = now.getDate();
  const serviceDate = useMemo(
    () => new Date(serviceYear, serviceMonth, serviceDay),
    [serviceDay, serviceMonth, serviceYear],
  );
  const timetableDepartures = useMemo(
    () =>
      selectedStop
        ? getTimetableDepartures(
            timetables,
            serviceDate,
            selectedStopPoleIds,
            stopNamesByPoleId,
          )
        : [],
    [selectedStop, selectedStopPoleIds, serviceDate, stopNamesByPoleId, timetables],
  );
  const timetableMinuteTimestamp = Math.floor(now.getTime() / 60_000) * 60_000;
  const timetableNow = useMemo(
    () => new Date(timetableMinuteTimestamp),
    [timetableMinuteTimestamp],
  );
  const liveAnalysisTimestamp = Math.floor(now.getTime() / 30_000) * 30_000;
  const liveAnalysisNow = useMemo(
    () => new Date(liveAnalysisTimestamp),
    [liveAnalysisTimestamp],
  );
  const timetableDiagnostics = useMemo(() => {
    let timetableObjects = 0;
    let departureTimes = 0;
    const calendars = new Set<string>();
    const selectedPoleIds = new Set(selectedStop?.poleIds || []);

    for (const timetable of timetables) {
      const calendar = timetable['odpt:calendar'];
      if (typeof calendar === 'string') calendars.add(calendar);
      else if (calendar?.['@id']) calendars.add(calendar['@id']);

      const objects = (timetable['odpt:busTimetableObject'] || []).filter((item) => {
        const pole = item['odpt:busstopPole'];
        const poleId = typeof pole === 'string' ? pole : pole?.['@id'];
        return selectedPoleIds.has(poleId || '');
      });
      timetableObjects += objects.length;
      departureTimes += objects.filter((item) => Boolean(item['odpt:departureTime'])).length;
    }

    return {
      timetableObjects,
      departureTimes,
      calendars: [...calendars].join(', ') || 'なし',
    };
  }, [selectedStop, timetables]);
  const filteredDepartures = useMemo(
    () => getDeparturesForChoice(timetableDepartures, selectedRouteKey),
    [selectedRouteKey, timetableDepartures],
  );
  const liveArrivalAnalysis = useMemo(() => {
    if (!selectedStop || !isCurrentCalendar) {
      return {
        predictions: [],
        diagnostics: {
          freshBuses: 0,
          busesWithRoutePattern: 0,
          timetableMatches: 0,
          sourceStopMatches: 0,
          arrivalEstimates: 0,
          excludedTerminals: 0,
        },
      };
    }
    const startedAt = Date.now();
    const analysis = analyzeLiveArrivals(liveBuses, timetables, {
      stopIds: selectedStopPoleIds,
      stopNames: stopNamesByPoleId,
      now: liveAnalysisNow,
    });
    const durationMs = Date.now() - startedAt;
    if (durationMs >= 50) {
      recordDiagnostic('live_arrivals.analysis.slow', {
        busCount: liveBuses.length,
        timetableCount: timetables.length,
        predictionCount: analysis.predictions.length,
        durationMs,
      });
    }
    return analysis;
  }, [
      isCurrentCalendar,
      liveAnalysisNow,
      liveBuses,
      selectedStop,
      selectedStopPoleIds,
      stopNamesByPoleId,
      timetables,
    ]);
  const liveArrivalPredictions = liveArrivalAnalysis.predictions;
  const filteredLiveArrivals = useMemo(
    () => getDeparturesForChoice(liveArrivalPredictions, selectedRouteKey),
    [liveArrivalPredictions, selectedRouteKey],
  );
  const timetableFallbackDepartures = useMemo(() => {
    if (filteredLiveArrivals.length >= 3) return [];
    const candidates = getUpcomingTimetableDepartures(
      filteredDepartures,
      timetableNow,
      filteredDepartures.length,
    );
    const supplements: Departure[] = [];
    for (const candidate of candidates) {
      if (
        filteredLiveArrivals.some((prediction) =>
          isDuplicateTimetablePrediction(prediction, candidate),
        ) ||
        supplements.some((scheduled) =>
          isDuplicateTimetablePrediction(scheduled, candidate),
        )
      ) {
        continue;
      }
      supplements.push(candidate);
      if (filteredLiveArrivals.length + supplements.length >= 3) break;
    }
    return supplements;
  }, [filteredDepartures, filteredLiveArrivals, timetableMinuteTimestamp]);
  const showingTimetableSupplement =
    activeView === 'next' && timetableFallbackDepartures.length > 0;
  const showingTimetableFallback =
    showingTimetableSupplement && filteredLiveArrivals.length === 0;
  const departures = useMemo(
    () =>
      activeView === 'timetable'
        ? filteredDepartures
        : [...filteredLiveArrivals, ...timetableFallbackDepartures].sort(
            (a, b) => a.departure.getTime() - b.departure.getTime(),
          ),
    [activeView, filteredDepartures, filteredLiveArrivals, timetableFallbackDepartures],
  );
  const liveDepartureCount =
    activeView === 'next'
      ? departures.filter((departure) => Boolean(departure.liveObservedAt)).length
      : 0;
  const timetableSupplementCount =
    activeView === 'next' ? departures.length - liveDepartureCount : 0;
  const timetableHourGroups = useMemo(
    () => groupDeparturesByHour(filteredDepartures),
    [filteredDepartures],
  );
  const currentTimetableGroupIndex = useMemo(() => {
    if (timetableHourGroups.length === 0) return -1;
    const currentHourIndex = timetableHourGroups.findIndex(
      (group) =>
        group.date.getFullYear() === timetableNow.getFullYear() &&
        group.date.getMonth() === timetableNow.getMonth() &&
        group.date.getDate() === timetableNow.getDate() &&
        group.hour === timetableNow.getHours(),
    );
    if (currentHourIndex >= 0) return currentHourIndex;

    const nextDepartureIndex = timetableHourGroups.findIndex((group) =>
      group.departures.some((departure) => departure.departure >= timetableNow),
    );
    return nextDepartureIndex >= 0 ? nextDepartureIndex : timetableHourGroups.length - 1;
  }, [timetableHourGroups, timetableNow]);
  const timetableLegend = useMemo(() => {
    const services = new Map<
      string,
      { destination: string; route: string; count: number; officialMark?: string }
    >();
    for (const departure of filteredDepartures) {
      const destination = getDepartureDestination(departure);
      const route = getDepartureRoute(departure);
      const key = getTimetableServiceKey(departure);
      const timetableSign = departure.timetable['odpt:busTimetableObject']?.find(
        (item) => item['odpt:destinationSign'],
      )?.['odpt:destinationSign'];
      const officialMark =
        getExplicitTimetableDestinationMark(
          departure.timetableObject['odpt:destinationSign'],
        ) || getExplicitTimetableDestinationMark(timetableSign);
      const service = services.get(key) || {
        destination,
        route,
        count: 0,
        officialMark,
      };
      if (!service.officialMark && officialMark) service.officialMark = officialMark;
      service.count += 1;
      services.set(key, service);
    }

    return [...services.entries()]
      .sort(
        ([, left], [, right]) =>
          left.route.localeCompare(right.route, 'ja', { numeric: true }) ||
          left.destination.localeCompare(right.destination, 'ja'),
      )
      .map(([key, service], index) => ({
        ...service,
        key,
        mark: getTimetableDestinationMark(service.destination, service.officialMark),
        label: `${service.route} ${shortenTimetableDestination(service.destination)}`,
        color: TIMETABLE_COLORS[index % TIMETABLE_COLORS.length],
      }));
  }, [filteredDepartures]);
  const timetableColorByService = useMemo(
    () => new Map(timetableLegend.map((item) => [item.key, item.color])),
    [timetableLegend],
  );
  const nextScheduledDeparture = useMemo(() => {
    if (!isCurrentCalendar) return null;
    for (const hourGroup of timetableHourGroups) {
      const departure = hourGroup.departures.find((item) => item.departure >= now);
      if (departure) return departure;
    }
    return null;
  }, [isCurrentCalendar, now, timetableHourGroups]);
  useEffect(() => {
    if (
      !selectedStop ||
      selectedDeparture ||
      activeView !== 'timetable' ||
      loadingTimetable ||
      currentTimetableGroupIndex < 0
    ) {
      return;
    }

    const frame = requestAnimationFrame(() => {
      timetableListRef.current?.scrollToIndex({
        index: currentTimetableGroupIndex,
        animated: false,
        viewPosition: 0,
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [
    activeView,
    currentTimetableGroupIndex,
    loadingTimetable,
    selectedDeparture,
    selectedRouteKey,
    selectedStop,
  ]);
  const selectedChoice = timetableChoices.find((choice) => choice.key === selectedRouteKey);
  const selectedDestination = getDestinationFromChoiceKey(selectedRouteKey);
  const selectedDirectionGroup = timetableDirectionGroups.find(
    (group) => group.key === selectedRouteKey,
  );

  const refresh = useCallback(() => {
    setRefreshing(true);
    void loadStops(true);
    void refreshSelectedStop();
  }, [loadStops, refreshSelectedStop]);

  const toggleFavorite = useCallback(async (stop: BusStopGroup) => {
    setFavorites((current) => {
      const isFavorite = stop.poleIds.some((id) => current.includes(id));
      const next = isFavorite
        ? current.filter((id) => !stop.poleIds.includes(id))
        : [stop.id, ...current];
      void AsyncStorage.setItem(FAVORITES_KEY, JSON.stringify(next)).catch((error: unknown) => {
        Alert.alert('保存できませんでした', 'お気に入りを端末に保存できませんでした。');
        console.warn('お気に入りを保存できませんでした', error);
      });
      return next;
    });
  }, []);

  const showStop = useCallback((stop: BusStopGroup) => {
    recordDiagnostic('stop.opened', { stop: stopName(stop) });
    routeChooserOpenRef.current = false;
    setRouteChooserVisible(false);
    setSelectedCalendar(getCalendarForDate(new Date()));
    setSelectedRouteKey('all');
    setSelectedView('next');
    setSelectedDeparture(null);
    setSelectedStop(stop);
  }, []);

  const showStopTimetable = useCallback(
    (stopId: string) => {
      const stop = stopGroups.find(
        (group) =>
          group.poleIds.includes(stopId) ||
          group.poles.some((pole) => pole.idAliases.includes(stopId)),
      );
      if (!stop) {
        Alert.alert('時刻表を表示できません', 'この停留所の情報が見つかりませんでした。');
        return;
      }

      setSelectedCalendar(serviceCalendar);
      setSelectedRouteKey('all');
      setSelectedView('timetable');
      setSelectedDeparture(null);
      routeChooserOpenRef.current = false;
      setRouteChooserVisible(false);
      recordDiagnostic('timetable.stop_selected', { stop: stopName(stop) });
      setSelectedStop(stop);
    },
    [serviceCalendar, stopGroups],
  );

  const startOrUpdateLiveActivity = useCallback(async (departure: Departure) => {
    if (!selectedStop || liveActivityOperationRef.current) return;
    liveActivityOperationRef.current = true;
    setLiveActivityBusy(true);
    try {
      const departureTime = departure.departure.getTime();
      const followingLiveDepartures = filteredLiveArrivals.filter(
        (candidate) =>
          candidate.departure.getTime() > departureTime + 1_000 &&
          !isRealtimeScheduleDuplicate(candidate, departure),
      );
      const followingTimetableDepartures = getUpcomingTimetableDepartures(
        filteredDepartures,
        departure.departure,
        24,
      ).filter(
        (candidate) =>
          candidate.departure.getTime() > departureTime + 1_000 &&
          !isRealtimeScheduleDuplicate(departure, candidate) &&
          !followingLiveDepartures.some((prediction) =>
            isDuplicateTimetablePrediction(prediction, candidate),
          ),
      );
      const followingDepartures = [...followingLiveDepartures, ...followingTimetableDepartures]
        .sort((left, right) => left.departure.getTime() - right.departure.getTime())
        .filter((candidate, index, list) => {
          const firstIndex = list.findIndex(
            (item) =>
              item.departure.getTime() === candidate.departure.getTime() &&
              getDepartureDestination(item) === getDepartureDestination(candidate) &&
              getDepartureRoute(item) === getDepartureRoute(candidate),
          );
          return firstIndex === index;
        })
        .slice(0, 7);
      const trackedDepartures = [departure, ...followingDepartures];
      await LiveActivity.startOrUpdate({
        stopName: stopName(selectedStop),
        departures: trackedDepartures.map((item) => ({
          destination: getDepartureDestination(item),
          routeName: getDepartureRoute(item),
          departureTimestamp: item.departure.getTime(),
        })),
      });
      setLiveActivityActive(true);
      setLiveActivityDepartureTimestamp(departureTime);
      recordDiagnostic('live_activity.started', {
        stop: stopName(selectedStop),
        departureTimestamp: departureTime,
        trackedDepartureCount: trackedDepartures.length,
      });
    } catch (error) {
      recordDiagnostic('live_activity.start_failed', { error });
      Alert.alert(
        'ライブアクティビティを開始できません',
        error instanceof Error ? error.message : 'iOS 16.2以降の実機でお試しください。',
      );
    } finally {
      liveActivityOperationRef.current = false;
      setLiveActivityBusy(false);
    }
  }, [filteredDepartures, filteredLiveArrivals, selectedStop]);

  const endLiveActivity = useCallback(async () => {
    if (liveActivityOperationRef.current) return;
    liveActivityOperationRef.current = true;
    setLiveActivityBusy(true);
    try {
      await LiveActivity.end();
      setLiveActivityActive(false);
      setLiveActivityDepartureTimestamp(null);
      recordDiagnostic('live_activity.ended');
    } catch (error) {
      recordDiagnostic('live_activity.end_failed', { error });
      Alert.alert(
        'ライブアクティビティを終了できません',
        error instanceof Error ? error.message : 'もう一度お試しください。',
      );
    } finally {
      liveActivityOperationRef.current = false;
      setLiveActivityBusy(false);
    }
  }, []);

  const chooseRoute = useCallback(
    (routeKey: string) => {
      recordDiagnostic('route.selected', {
        mode: routeChooserMode,
        routeKey,
        unchanged: selectedRouteKey === routeKey,
        timetableCount: timetables.length,
        timetableDepartureCount: timetableDepartures.length,
        liveArrivalCount: liveArrivalPredictions.length,
      });
      if (selectedRouteKey !== routeKey) setSelectedRouteKey(routeKey);
      routeChooserOpenRef.current = false;
      setRouteChooserVisible(false);
    },
    [
      liveArrivalPredictions.length,
      routeChooserMode,
      selectedRouteKey,
      timetableDepartures.length,
      timetables.length,
    ],
  );

  const shareDiagnosticLogs = useCallback(async () => {
    if (diagnosticsExportInFlightRef.current) return;
    diagnosticsExportInFlightRef.current = true;
    try {
      recordDiagnostic('diagnostics.export.requested');
      const message = await exportDiagnosticLog();
      recordDiagnostic('diagnostics.export.prepared', { characters: message.length });
      await flushDiagnosticLog();
      await Share.share({
        title: '西武バスアプリ診断ログ',
        message,
      });
      recordDiagnostic('diagnostics.export.completed', { characters: message.length });
      await flushDiagnosticLog();
    } catch (error) {
      recordDiagnostic('diagnostics.export_failed', { error });
      await flushDiagnosticLog();
      Alert.alert(
        '診断ログを共有できません',
        error instanceof Error ? error.message : 'もう一度お試しください。',
      );
    } finally {
      diagnosticsExportInFlightRef.current = false;
    }
  }, []);

  const goBackFromStopModal = useCallback(() => {
    if (selectedDeparture) {
      recordDiagnostic('gesture.back', { screen: 'itinerary' });
      setSelectedDeparture(null);
      return;
    }
    recordDiagnostic('gesture.back', { screen: 'stop' });
    setSelectedStop(null);
  }, [selectedDeparture]);

  const stopModalPanResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponderCapture: (_, gesture) => {
          const horizontalBack =
            gesture.dx > 12 && gesture.dx > Math.abs(gesture.dy) * 1.25;
          const verticalDismiss =
            gesture.dy > 12 &&
            gesture.dy > Math.abs(gesture.dx) * 1.25;
          return horizontalBack || verticalDismiss;
        },
        onPanResponderMove: (_, gesture) => {
          if (gesture.dx > 0 && gesture.dx > Math.abs(gesture.dy) * 1.25) {
            mainModalTranslation.setValue({
              x: Math.min(gesture.dx, windowWidth),
              y: 0,
            });
          } else if (gesture.dy > 0) {
            mainModalTranslation.setValue({
              x: 0,
              y: Math.min(gesture.dy, mainDismissDistance),
            });
          }
        },
        onPanResponderRelease: (_, gesture) => {
          const shouldGoBack =
            gesture.dx > windowWidth * 0.24 &&
            gesture.dx > Math.abs(gesture.dy) * 1.25;
          const shouldDismiss =
            gesture.dy > mainDismissDistance * 0.45 &&
            gesture.dy > Math.abs(gesture.dx) * 1.25;
          if (shouldGoBack || shouldDismiss) {
            const toValue = shouldGoBack
              ? { x: windowWidth, y: 0 }
              : { x: 0, y: mainDismissDistance };
            Animated.timing(mainModalTranslation, {
              toValue,
              duration: 180,
              useNativeDriver: true,
            }).start(({ finished }) => {
              if (!finished) return;
              mainModalTranslation.setValue({ x: 0, y: 0 });
              goBackFromStopModal();
            });
            return;
          }
          Animated.spring(mainModalTranslation, {
            toValue: { x: 0, y: 0 },
            useNativeDriver: true,
            speed: 20,
            bounciness: 3,
          }).start();
        },
        onPanResponderTerminate: () => {
          Animated.spring(mainModalTranslation, {
            toValue: { x: 0, y: 0 },
            useNativeDriver: true,
            speed: 20,
            bounciness: 3,
          }).start();
        },
      }),
    [
      goBackFromStopModal,
      mainDismissDistance,
      mainModalTranslation,
      windowWidth,
    ],
  );

  const routeModalPanResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponderCapture: (_, gesture) => {
          const horizontalBack =
            gesture.dx > 12 && gesture.dx > Math.abs(gesture.dy) * 1.25;
          const verticalDismiss =
            gesture.dy > 12 &&
            gesture.dy > Math.abs(gesture.dx) * 1.25;
          return horizontalBack || verticalDismiss;
        },
        onPanResponderMove: (_, gesture) => {
          if (gesture.dx > 0 && gesture.dx > Math.abs(gesture.dy) * 1.25) {
            routeModalTranslation.setValue({
              x: Math.min(gesture.dx, windowWidth),
              y: 0,
            });
          } else if (gesture.dy > 0) {
            routeModalTranslation.setValue({
              x: 0,
              y: Math.min(gesture.dy, routeDismissDistance),
            });
          }
        },
        onPanResponderRelease: (_, gesture) => {
          const shouldClose =
            (gesture.dx > windowWidth * 0.24 &&
              gesture.dx > Math.abs(gesture.dy) * 1.25) ||
            (gesture.dy > routeDismissDistance * 0.45 &&
              gesture.dy > Math.abs(gesture.dx) * 1.25);
          if (shouldClose) {
            Animated.timing(routeModalTranslation, {
              toValue:
                gesture.dx > gesture.dy
                  ? { x: windowWidth, y: 0 }
                  : { x: 0, y: routeDismissDistance },
              duration: 180,
              useNativeDriver: true,
            }).start(({ finished }) => {
              if (!finished) return;
              routeModalTranslation.setValue({ x: 0, y: 0 });
              routeChooserOpenRef.current = false;
              setRouteChooserVisible(false);
              recordDiagnostic('gesture.back', { screen: 'route_chooser' });
            });
            return;
          }
          Animated.spring(routeModalTranslation, {
            toValue: { x: 0, y: 0 },
            useNativeDriver: true,
            speed: 20,
            bounciness: 3,
          }).start();
        },
        onPanResponderTerminate: () => {
          Animated.spring(routeModalTranslation, {
            toValue: { x: 0, y: 0 },
            useNativeDriver: true,
            speed: 20,
            bounciness: 3,
          }).start();
        },
      }),
    [routeDismissDistance, routeModalTranslation, windowWidth],
  );

  const renderStop = useCallback(
    ({ item }: { item: BusStopGroup }) => {
      const isFavorite = item.poleIds.some((id) => favorites.includes(id));
      const distance = location
        ? Math.min(
            ...item.poles.map((pole) =>
              distanceInMeters(location, {
                latitude: pole.latitude,
                longitude: pole.longitude,
              }),
            ),
          )
        : null;
      return (
        <Pressable
          onPress={() => showStop(item)}
          style={({ pressed }) => [styles.stopCard, pressed && styles.pressed]}
        >
          <View style={styles.stopText}>
            <Text style={styles.stopName}>{stopName(item)}</Text>
            <Text style={styles.stopSubtext}>
              {distance === null || distance === undefined
                ? item.kana || '西武バス'
                : formatDistance(distance)}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isFavorite ? 'お気に入りを解除' : 'お気に入りに登録'}
            hitSlop={10}
            onPress={() => void toggleFavorite(item)}
            style={styles.starButton}
          >
            <Text style={[styles.star, isFavorite && styles.starSelected]}>
              {isFavorite ? '★' : '☆'}
            </Text>
          </Pressable>
          <Text style={styles.chevron}>›</Text>
        </Pressable>
      );
    },
    [favorites, location, showStop, toggleFavorite],
  );

  const departureListNow = activeView === 'timetable' ? timetableNow : now;
  const renderDepartureItem = useCallback(
    ({ item }: { item: Departure | TimetableHourGroup }) =>
      'departures' in item ? (
        <TimetableHourGroupRow
          group={item}
          now={timetableNow}
          onSelect={setSelectedDeparture}
          highlightCurrentTime={isCurrentCalendar}
          nextDeparture={nextScheduledDeparture}
          colorByService={timetableColorByService}
        />
      ) : (
        <DepartureRow
          departure={item}
          now={departureListNow}
          showCountdown={activeView === 'next' && Boolean(item.liveObservedAt)}
          isTimetableFallback={activeView === 'next' && !item.liveObservedAt}
          onPress={() => setSelectedDeparture(item)}
        />
      ),
    [
      activeView,
      departureListNow,
      isCurrentCalendar,
      nextScheduledDeparture,
      timetableColorByService,
      timetableNow,
    ],
  );

  const listHeader = useMemo(() => (
    <View>
      <View style={styles.brandRow}>
        <Text style={styles.brandTitle}>バス停</Text>
        {Platform.OS !== 'web' && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="診断ログを共有"
            onPress={() => void shareDiagnosticLogs()}
            hitSlop={8}
            style={({ pressed }) => [styles.diagnosticsButton, pressed && styles.pressed]}
          >
            <Text style={styles.diagnosticsButtonText}>ログ</Text>
          </Pressable>
        )}
      </View>

      {loadError && stops.length > 0 && (
        <View style={styles.refreshError}>
          <Text style={styles.refreshErrorText}>{loadError}</Text>
          <Pressable onPress={() => void loadStops(true)}>
            <Text style={styles.retryText}>再試行</Text>
          </Pressable>
        </View>
      )}
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>お気に入り</Text>
      </View>
      {favoriteStops.length > 0 ? (
        <FlatList
          data={favoriteStops}
          horizontal
          keyExtractor={(item) => item.id}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.favoriteRail}
          renderItem={({ item }) => (
            <Pressable
              onPress={() => showStop(item)}
              style={({ pressed }) => [styles.favoriteCard, pressed && styles.pressed]}
            >
              <Text style={styles.favoriteStar}>★</Text>
              <Text numberOfLines={1} style={styles.favoriteName}>
                {stopName(item)}
              </Text>
            </Pressable>
          )}
        />
      ) : (
        <View style={styles.favoriteEmpty}>
          <Text style={styles.favoriteEmptyStar}>☆</Text>
          <Text style={styles.favoriteEmptyText}>お気に入りなし</Text>
        </View>
      )}

      <View style={styles.searchBox}>
        <Text style={styles.searchIcon}>⌕</Text>
        <TextInput
          accessibilityLabel="バス停を検索"
          onChangeText={setSearch}
          placeholder="バス停名・よみがなで検索"
          placeholderTextColor="#9AA49E"
          returnKeyType="search"
          style={styles.searchInput}
          value={search}
        />
        {search.length > 0 && (
          <Pressable accessibilityLabel="検索をクリア" onPress={() => setSearch('')}>
            <Text style={styles.clearSearch}>×</Text>
          </Pressable>
        )}
      </View>
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>近くのバス停</Text>
        {locationMessage && <Text style={styles.locationHint}>{locationMessage}</Text>}
      </View>
    </View>
  ), [
    favoriteStops,
    loadError,
    loadStops,
    locationMessage,
    search,
    shareDiagnosticLogs,
    showStop,
    stops.length,
  ]);
  const stopListRefreshControl = useMemo(
    () => (
      <RefreshControl
        colors={[COLORS.green]}
        onRefresh={refresh}
        refreshing={refreshing}
        tintColor={COLORS.green}
      />
    ),
    [refresh, refreshing],
  );
  const selectedStopRefreshControl = useMemo(
    () => (
      <RefreshControl
        colors={[COLORS.green]}
        onRefresh={() => void refreshSelectedStop()}
        refreshing={refreshingSelectedStop}
        tintColor={COLORS.green}
      />
    ),
    [refreshSelectedStop, refreshingSelectedStop],
  );

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar style="dark" />
      <FlatList
        data={orderedStops}
        keyExtractor={(item) => item.id}
        renderItem={renderStop}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={
          loadingStops ? (
            <View style={styles.centerState}>
              <ActivityIndicator color={COLORS.green} />
            </View>
          ) : loadError ? (
            <View style={styles.centerState}>
              <Text style={styles.stateText}>{loadError}</Text>
              <Pressable onPress={() => void loadStops(true)} style={styles.retryButton}>
                <Text style={styles.retryText}>再読み込み</Text>
              </Pressable>
            </View>
          ) : (
            <View style={styles.centerState}>
              <Text style={styles.stateText}>該当するバス停がありません</Text>
            </View>
          )
        }
        contentContainerStyle={styles.listContent}
        refreshControl={stopListRefreshControl}
        initialNumToRender={12}
        maxToRenderPerBatch={12}
        windowSize={7}
        keyboardShouldPersistTaps="handled"
      />
      <Modal
        animationType="slide"
        onRequestClose={goBackFromStopModal}
        presentationStyle={Platform.OS === 'ios' ? 'pageSheet' : 'fullScreen'}
        visible={selectedStop !== null}
      >
        <SafeAreaView style={styles.modalSafeArea}>
          <Animated.View
            {...stopModalPanResponder.panHandlers}
            onLayout={({ nativeEvent }) => {
              const height = nativeEvent.layout.height;
              setMainModalHeight((current) => (current === height ? current : height));
            }}
            style={[
              styles.modalAnimatedContent,
              { transform: mainModalTranslation.getTranslateTransform() },
            ]}
          >
          <View style={styles.modalHeader}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={selectedDeparture ? '時刻表に戻る' : '閉じる'}
              onPress={goBackFromStopModal}
            >
              <Text style={styles.modalClose}>{selectedDeparture ? '戻る' : '閉じる'}</Text>
            </Pressable>
            <Text numberOfLines={1} style={styles.modalTitle}>
              {selectedDeparture
                ? getDepartureDestination(selectedDeparture)
                : selectedStop
                  ? stopName(selectedStop)
                  : ''}
            </Text>
            <View style={styles.modalHeaderSpacer} />
          </View>
          {selectedDeparture ? (
            <ItineraryDetails
              departure={selectedDeparture}
              selectedStopName={selectedStop ? stopName(selectedStop) : ''}
              stopNames={stopNamesByPoleId}
              onSelectStop={showStopTimetable}
              canTrack={
                Platform.OS === 'ios' &&
                LiveActivity.isAvailable &&
                isCurrentCalendar &&
                !liveActivityBusy
              }
              isTracked={
                selectedDeparture?.departure.getTime() === liveActivityDepartureTimestamp
              }
              onTrackDeparture={(departure) => void startOrUpdateLiveActivity(departure)}
            />
          ) : selectedStop && (
            <FlatList<Departure | TimetableHourGroup>
              ref={timetableListRef}
              data={activeView === 'timetable' ? timetableHourGroups : departures}
              keyExtractor={(item, index) =>
                'departures' in item
                  ? item.key
                  : `${item.departure.toISOString()}-${item.timetable['@id']}-${index}`
              }
              contentContainerStyle={styles.detailContent}
              onScrollToIndexFailed={({ index, averageItemLength }) => {
                timetableListRef.current?.scrollToOffset({
                  offset: averageItemLength * index,
                  animated: false,
                });
                requestAnimationFrame(() => {
                  timetableListRef.current?.scrollToIndex({
                    index,
                    animated: false,
                    viewPosition: 0,
                  });
                });
              }}
              refreshControl={selectedStopRefreshControl}
              ListHeaderComponent={
                <View>
                  <View style={styles.calendarSelector}>
                    {CALENDAR_OPTIONS.map((option) => {
                      const selected = selectedCalendar === option.calendar;
                      return (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ selected }}
                          key={option.calendar}
                          onPress={() => {
                            recordDiagnostic('calendar.selected', {
                              calendar: option.calendar,
                            });
                            setSelectedCalendar(option.calendar);
                            setSelectedRouteKey('all');
                            setSelectedView(
                              option.calendar === serviceCalendar ? 'next' : 'timetable',
                            );
                          }}
                          style={[
                            styles.calendarButton,
                            selected && styles.calendarButtonSelected,
                          ]}
                        >
                          <Text
                            style={[
                              styles.calendarButtonText,
                              selected && styles.calendarButtonTextSelected,
                            ]}
                          >
                            {option.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  <View style={styles.routeChooserRow}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="行き先・系統を変更"
                      onPress={() => {
                        if (routeChooserOpenRef.current) return;
                        routeChooserOpenRef.current = true;
                        routeModalTranslation.setValue({ x: 0, y: 0 });
                        setRouteChooserVisible(true);
                        recordDiagnostic('route_chooser.opened', {
                          stop: stopName(selectedStop),
                          routeCount: timetableChoices.length,
                        });
                      }}
                      style={styles.routeChooserSelection}
                    >
                      <View style={styles.routeChooserSelectionText}>
                        <Text numberOfLines={1} style={styles.routeChooserLabel}>
                          {selectedRouteKey === 'all'
                            ? 'すべて'
                            : selectedDestination
                              ? selectedDestination
                              : selectedDirectionGroup?.label ||
                                selectedChoice?.label ||
                                '行先・系統を選択'}
                        </Text>
                      </View>
                      <Text style={styles.routeOptionCheck}>›</Text>
                    </Pressable>
                  </View>
                  {isCurrentCalendar && (
                    <View style={styles.viewSelector}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ selected: selectedView === 'next' }}
                        onPress={() => setSelectedView('next')}
                        style={[
                          styles.viewSelectorButton,
                          selectedView === 'next' && styles.viewSelectorButtonSelected,
                        ]}
                      >
                        <Text
                          style={[
                            styles.viewSelectorText,
                            selectedView === 'next' && styles.viewSelectorTextSelected,
                          ]}
                        >
                          次のバス
                        </Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ selected: selectedView === 'timetable' }}
                        onPress={() => setSelectedView('timetable')}
                        style={[
                          styles.viewSelectorButton,
                          selectedView === 'timetable' && styles.viewSelectorButtonSelected,
                        ]}
                      >
                        <Text
                          style={[
                            styles.viewSelectorText,
                            selectedView === 'timetable' && styles.viewSelectorTextSelected,
                          ]}
                        >
                          時刻表
                        </Text>
                      </Pressable>
                    </View>
                  )}
                  {activeView === 'next' && (
                    <View style={styles.liveStatusRow}>
                      <View
                        style={[
                          styles.liveStatusDot,
                          {
                            backgroundColor: liveBusError
                              ? COLORS.red
                              : showingTimetableFallback
                                ? COLORS.orange
                                : COLORS.green,
                          },
                        ]}
                      />
                      <Text numberOfLines={1} style={styles.liveStatusText}>
                        {liveBusError
                          ? '更新エラー'
                          : showingTimetableFallback
                            ? '時刻表'
                            : showingTimetableSupplement
                              ? `予測 ${liveDepartureCount} ・ 時刻表 ${timetableSupplementCount}`
                              : filteredLiveArrivals.length > 0
                                ? 'リアルタイム'
                                : '運行情報なし'}
                      </Text>
                      {liveBusUpdatedAt && (
                        <Text style={styles.liveStatusTime}>
                          {liveBusUpdatedAt.toLocaleTimeString('ja-JP', {
                            hour: '2-digit',
                            minute: '2-digit',
                            hour12: false,
                          })}
                        </Text>
                      )}
                    </View>
                  )}
                  {activeView === 'timetable' && timetableLegend.length > 0 && (
                    <View style={styles.timetableLegendContainer}>
                      <ScrollView
                        horizontal
                        contentContainerStyle={styles.timetableLegendRail}
                        showsHorizontalScrollIndicator
                      >
                        {timetableLegend.map((item) => (
                          <View
                            accessibilityLabel={`${item.destination} ${item.route} ${item.count}便`}
                            key={item.key}
                            style={styles.timetableLegendItem}
                          >
                            <View
                              style={[
                                styles.timetableLegendDot,
                                { backgroundColor: item.color },
                              ]}
                            />
                            <Text style={[styles.timetableLegendMark, { color: item.color }]}>
                              {item.mark}
                            </Text>
                            <Text numberOfLines={1} style={styles.timetableLegendLabel}>
                              {item.label}
                            </Text>
                            <Text style={styles.timetableLegendCount}>{item.count}</Text>
                          </View>
                        ))}
                      </ScrollView>
                    </View>
                  )}
                  {loadingTimetable && (
                    <View style={styles.inlineLoading}>
                      <ActivityIndicator color={COLORS.green} />
                    </View>
                  )}
                  {activeView === 'next' && liveBusError && (
                    <Text selectable style={styles.liveErrorText}>
                      {liveBusError}
                    </Text>
                  )}
                  {timetableError && (
                    <View style={styles.errorBox}>
                      <Text selectable style={styles.errorText}>
                        {timetableError}
                      </Text>
                      <Pressable
                        onPress={() => {
                          const stop = selectedStop;
                          setSelectedStop(null);
                          setTimeout(() => setSelectedStop(stop), 0);
                        }}
                      >
                        <Text style={styles.retryText}>再試行</Text>
                      </Pressable>
                    </View>
                  )}
                  {!loadingTimetable &&
                    !timetableError &&
                    !(activeView === 'next' && loadingLiveBuses) &&
                    !(activeView === 'next' && liveBusError) &&
                    departures.length === 0 && (
                    <View style={styles.noDepartures}>
                      <Text style={styles.noDeparturesTitle}>便がありません</Text>
                      <Text selectable style={styles.stateText}>
                        {activeView === 'timetable'
                          ? `診断: ODPT ${timetables.length}件 / 時刻表object ${timetableDiagnostics.timetableObjects}件 / 発車時刻 ${timetableDiagnostics.departureTimes}件 / calendar ${timetableDiagnostics.calendars}`
                          : `診断: 運行情報 ${liveBuses.length}件 / 有効 ${liveArrivalAnalysis.diagnostics.freshBuses}件 / 時刻表一致 ${liveArrivalAnalysis.diagnostics.timetableMatches}件 / 停留所時刻一致 ${liveArrivalAnalysis.diagnostics.sourceStopMatches}件 / 到着見込 ${liveArrivalAnalysis.diagnostics.arrivalEstimates}件 / 終点除外 ${liveArrivalAnalysis.diagnostics.excludedTerminals}件`}
                      </Text>
                    </View>
                  )}
                </View>
              }
              renderItem={renderDepartureItem}
              ListFooterComponent={
                activeView === 'next' &&
                departures[0] &&
                Platform.OS === 'ios' &&
                LiveActivity.isAvailable ? (
                  <View style={styles.liveActions}>
                    <Pressable
                      disabled={!departures[0] || !isCurrentCalendar || liveActivityBusy}
                      onPress={() => departures[0] && void startOrUpdateLiveActivity(departures[0])}
                      style={({ pressed }) => [
                        styles.liveStartButton,
                        (!departures[0] || !isCurrentCalendar || liveActivityBusy) &&
                          styles.buttonDisabled,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text style={styles.liveStartText}>
                        {liveActivityActive &&
                        liveActivityDepartureTimestamp === departures[0].departure.getTime()
                          ? '◉  追跡を更新'
                          : '◉  次のバスを追跡'}
                      </Text>
                    </Pressable>
                    {liveActivityActive && (
                      <Pressable
                        disabled={liveActivityBusy}
                        onPress={() => void endLiveActivity()}
                        style={styles.liveEndButton}
                      >
                        <Text style={styles.liveEndText}>ライブアクティビティを終了</Text>
                      </Pressable>
                    )}
                  </View>
                ) : undefined
              }
            />
          )}
          </Animated.View>
        </SafeAreaView>
      </Modal>
      <Modal
        animationType="slide"
        onRequestClose={() => {
          routeChooserOpenRef.current = false;
          setRouteChooserVisible(false);
          recordDiagnostic('route_chooser.closed');
        }}
        presentationStyle={Platform.OS === 'ios' ? 'pageSheet' : 'fullScreen'}
        visible={routeChooserVisible}
      >
        <SafeAreaView style={styles.modalSafeArea}>
          <Animated.View
            {...routeModalPanResponder.panHandlers}
            onLayout={({ nativeEvent }) => {
              const height = nativeEvent.layout.height;
              setRouteModalHeight((current) => (current === height ? current : height));
            }}
            style={[
              styles.modalAnimatedContent,
              { transform: routeModalTranslation.getTranslateTransform() },
            ]}
          >
          <View style={styles.modalHeader}>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                routeChooserOpenRef.current = false;
                setRouteChooserVisible(false);
                recordDiagnostic('route_chooser.closed');
              }}
            >
              <Text style={styles.modalClose}>閉じる</Text>
            </Pressable>
            <Text style={styles.modalTitle}>方面・系統</Text>
            <View style={styles.modalHeaderSpacer} />
          </View>
          <FlatList<TimetableChoice | TimetableDirectionGroup>
            data={routeChooserMode === 'direction' ? timetableDirectionGroups : timetableChoices}
            keyExtractor={(item) => item.key}
            contentContainerStyle={styles.routeChooserList}
            ListHeaderComponent={
              <View>
                <View style={styles.routeChooserModes}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: routeChooserMode === 'direction' }}
                    onPress={() => {
                      setRouteChooserMode('direction');
                      recordDiagnostic('route_chooser.mode_selected', { mode: 'direction' });
                    }}
                    style={[
                      styles.routeChooserModeButton,
                      routeChooserMode === 'direction' && styles.routeChooserModeButtonSelected,
                    ]}
                  >
                    <Text
                      style={[
                        styles.routeChooserModeText,
                        routeChooserMode === 'direction' && styles.routeChooserModeTextSelected,
                      ]}
                    >
                      方面別
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: routeChooserMode === 'route' }}
                    onPress={() => {
                      setRouteChooserMode('route');
                      recordDiagnostic('route_chooser.mode_selected', { mode: 'route' });
                    }}
                    style={[
                      styles.routeChooserModeButton,
                      routeChooserMode === 'route' && styles.routeChooserModeButtonSelected,
                    ]}
                  >
                    <Text
                      style={[
                        styles.routeChooserModeText,
                        routeChooserMode === 'route' && styles.routeChooserModeTextSelected,
                      ]}
                    >
                      系統番号順
                    </Text>
                  </Pressable>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: selectedRouteKey === 'all' }}
                  onPress={() => chooseRoute('all')}
                  style={[
                    styles.allRoutesOption,
                    selectedRouteKey === 'all' && styles.routeOptionSelected,
                  ]}
                >
                  <View style={styles.routeOptionText}>
                    <Text style={styles.routeOptionDestination}>すべて</Text>
                  </View>
                  <Text style={styles.routeOptionCheck}>
                    {selectedRouteKey === 'all' ? '✓' : '›'}
                  </Text>
                </Pressable>
              </View>
            }
            renderItem={({ item }) => {
              const isDirectionGroup = 'choiceKeys' in item;
              const selected = selectedRouteKey === item.key;
              return (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() => chooseRoute(item.key)}
                  style={[
                    styles.routeOption,
                    isDirectionGroup && styles.routeDirectionOption,
                    selected && styles.routeOptionSelected,
                  ]}
                >
                  <View style={styles.routeOptionText}>
                    <Text style={isDirectionGroup ? styles.routeOptionDestination : styles.routeOptionRoute}>
                      {isDirectionGroup ? item.label : item.route}
                    </Text>
                    <Text style={styles.routeOptionDirection}>
                      {isDirectionGroup
                        ? item.routes.join(' ・ ')
                        : [item.destination, item.direction === '方面情報なし' ? null : `${item.direction}方面`]
                            .filter(Boolean)
                            .join(' ・ ')}
                    </Text>
                  </View>
                  <Text style={styles.routeOptionCheck}>{selected ? '✓' : '›'}</Text>
                </Pressable>
              );
            }}
            ListEmptyComponent={
              !loadingTimetable ? (
                <Text style={styles.routeChooserEmpty}>ありません</Text>
              ) : undefined
            }
          />
          </Animated.View>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

function DepartureRow({
  departure,
  now,
  showCountdown,
  isTimetableFallback,
  onPress,
}: {
  departure: Departure;
  now: Date;
  showCountdown: boolean;
  isTimetableFallback: boolean;
  onPress: () => void;
}) {
  const destination = getDepartureDestination(departure);
  const route = getDepartureRoute(departure);
  const direction = getTimetableDirection(departure.timetable);
  const routeDetails = [
    route,
    direction === '方面情報なし' ? null : direction,
  ]
    .filter(Boolean)
    .join(' ・ ');
  const nextDay =
    departure.departure.getFullYear() !== now.getFullYear() ||
    departure.departure.getMonth() !== now.getMonth() ||
    departure.departure.getDate() !== now.getDate();
  const formattedTime = departure.departure.toLocaleTimeString('ja-JP', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const sourceLabel = isTimetableFallback ? '時刻表からの便' : '到着予測';

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${sourceLabel} ${formattedTime} ${destination} ${route} の経路と到着予定を表示`}
      onPress={onPress}
      style={[
        styles.departureCard,
        showCountdown && styles.departureCardPrimary,
      ]}
    >
      <View style={styles.departureTimeColumn}>
        <Text style={[styles.departureTime, showCountdown && styles.departureTimePrimary]}>
          {nextDay ? '翌 ' : ''}
          {formattedTime}
        </Text>
        {isTimetableFallback && <Text style={styles.nextLabel}>時刻表</Text>}
      </View>
      <View style={styles.departureDetails}>
        <Text numberOfLines={1} style={styles.destination}>
          {destination}
        </Text>
        <Text numberOfLines={1} style={styles.routeName}>
          {routeDetails}
        </Text>
      </View>
      {showCountdown && (
        <LiveCountdown departureTimestamp={departure.departure.getTime()} />
      )}
    </Pressable>
  );
}

function LiveCountdown({ departureTimestamp }: { departureTimestamp: number }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <Text style={styles.countdown}>
      {formatCountdown(departureTimestamp - now)}
    </Text>
  );
}

function TimetableHourGroupRow({
  group,
  now,
  onSelect,
  highlightCurrentTime,
  nextDeparture,
  colorByService,
}: {
  group: TimetableHourGroup;
  now: Date;
  onSelect: (departure: Departure) => void;
  highlightCurrentTime: boolean;
  nextDeparture: Departure | null;
  colorByService: ReadonlyMap<string, string>;
}) {
  const isNextDay =
    group.date.getFullYear() !== now.getFullYear() ||
    group.date.getMonth() !== now.getMonth() ||
    group.date.getDate() !== now.getDate();
  const isCurrentHour =
    highlightCurrentTime && !isNextDay && group.hour === now.getHours();

  return (
    <View style={[styles.timetableHourGroup, isCurrentHour && styles.timetableCurrentHour]}>
      <View style={styles.timetableHourColumn}>
        {isNextDay && <Text style={styles.timetableNextDay}>翌</Text>}
        <Text style={[styles.timetableHourHeading, isCurrentHour && styles.timetableHourCurrent]}>
          {String(group.hour).padStart(2, '0')}
        </Text>
      </View>
      <View style={styles.timetableMinuteGrid}>
        {group.departures.map((departure, index) => {
          const minute = String(departure.departure.getMinutes()).padStart(2, '0');
          const isPast = highlightCurrentTime && departure.departure < now;
          const isNextDeparture = departure === nextDeparture;
          const color = colorByService.get(getTimetableServiceKey(departure)) || COLORS.green;
          const timetableSign = departure.timetable['odpt:busTimetableObject']?.find(
            (item) => item['odpt:destinationSign'],
          )?.['odpt:destinationSign'];
          const destinationMark = getTimetableDestinationMark(
            getDepartureDestination(departure),
            getExplicitTimetableDestinationMark(
              departure.timetableObject['odpt:destinationSign'],
            ) || getExplicitTimetableDestinationMark(timetableSign),
          );
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${isNextDeparture ? '次の便 ' : ''}${group.hour}時${minute}分 ${getDepartureDestination(departure)} ${getDepartureRoute(departure)}${isPast ? ' 発車済み' : ''} の経路と到着予定を表示`}
              key={`${departure.departure.toISOString()}-${departure.timetable['@id']}-${index}`}
              onPress={() => onSelect(departure)}
              style={({ pressed }) => [
                styles.timetableMinuteTile,
                isPast && styles.timetableMinutePast,
                pressed && styles.pressed,
              ]}
            >
              <Text
                style={[
                  styles.timetableMinute,
                  isPast && styles.timetableMinutePastText,
                  isNextDeparture && styles.timetableMinuteNextText,
                  !isPast && !isNextDeparture && { color },
                ]}
              >
                {minute}
              </Text>
              <Text
                style={[
                  styles.timetableDestinationMark,
                  { color: isPast ? COLORS.muted : color },
                ]}
              >
                {destinationMark}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function ItineraryDetails({
  departure,
  selectedStopName,
  stopNames,
  onSelectStop,
  canTrack,
  isTracked,
  onTrackDeparture,
}: {
  departure: Departure;
  selectedStopName: string;
  stopNames: ReadonlyMap<string, string>;
  onSelectStop: (stopId: string) => void;
  canTrack: boolean;
  isTracked: boolean;
  onTrackDeparture: (departure: Departure) => void;
}) {
  const itineraryListRef = useRef<FlatList<ItineraryStop> | null>(null);
  const itinerary = useMemo(
    () => getDepartureItinerary(departure, stopNames),
    [departure, stopNames],
  );
  const selectedStopIndex = itinerary.findIndex((item) => item.isSelectedStop);
  const destination = getDepartureDestination(departure);
  const route = getDepartureRoute(departure);
  const predictedAt = departure.departure.toLocaleTimeString('ja-JP', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  useEffect(() => {
    if (selectedStopIndex < 0) return;
    const frame = requestAnimationFrame(() => {
      itineraryListRef.current?.scrollToIndex({
        index: selectedStopIndex,
        animated: false,
        viewPosition: 0,
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [selectedStopIndex]);

  return (
    <FlatList<ItineraryStop>
      ref={itineraryListRef}
      data={itinerary}
      keyExtractor={(item) => item.id}
      contentContainerStyle={styles.detailContent}
      onScrollToIndexFailed={({ index, averageItemLength }) => {
        itineraryListRef.current?.scrollToOffset({
          offset: averageItemLength * index,
          animated: false,
        });
        requestAnimationFrame(() => {
          itineraryListRef.current?.scrollToIndex({
            index,
            animated: false,
            viewPosition: 0,
          });
        });
      }}
      ListHeaderComponent={
        <View style={styles.itineraryHeader}>
          <Text style={styles.itineraryRoute}>
            {selectedStopName} ・ {route}
          </Text>
          <View style={styles.itineraryMetaRow}>
            <View style={styles.itineraryTimeMeta}>
              <Text style={styles.itinerarySummaryTime}>{predictedAt}</Text>
              <Text style={styles.itineraryMetaLabel}>
                {departure.liveObservedAt ? '予測' : '時刻表'}
              </Text>
            </View>
            {canTrack && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="この便をライブアクティビティで追跡"
                onPress={() => onTrackDeparture(departure)}
                style={({ pressed }) => [
                  styles.itineraryTrackButton,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={styles.itineraryTrackText}>
                  {isTracked ? '◉ 追跡中' : '◉ 追跡'}
                </Text>
              </Pressable>
            )}
          </View>
        </View>
      }
      renderItem={({ item }) => (
        <View style={[styles.itineraryRow, item.isSelectedStop && styles.itineraryRowSelected]}>
          <View style={styles.itineraryTimeColumn}>
            <Text style={styles.itineraryTime}>
              {item.time
                ? item.time.toLocaleTimeString('ja-JP', {
                    hour: '2-digit',
                    minute: '2-digit',
                    hour12: false,
                  })
                : '--:--'}
            </Text>
            {(item.timeLabel === '通過実績' || item.timeLabel === '到着予測') && (
              <Text style={styles.itineraryTimeLabel}>
                {item.timeLabel === '通過実績' ? '通過' : '予測'}
              </Text>
            )}
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${item.name}の時刻表を表示`}
            onPress={() => onSelectStop(item.stopId)}
            style={styles.itineraryStopButton}
          >
            <Text style={styles.itineraryStopName}>{item.name}</Text>
          </Pressable>
        </View>
      )}
      ListEmptyComponent={
        <Text style={styles.routeChooserEmpty}>経由停留所の情報がありません</Text>
      }
    />
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: COLORS.white },
  listContent: { paddingHorizontal: 18, paddingBottom: 28 },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 10,
    paddingBottom: 12,
  },
  brandTitle: { color: COLORS.ink, fontSize: 23, fontWeight: '800' },
  diagnosticsButton: {
    minWidth: 48,
    minHeight: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  diagnosticsButtonText: { color: COLORS.muted, fontSize: 12, fontWeight: '700' },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  sectionTitle: { color: COLORS.ink, fontSize: 16, fontWeight: '800' },
  locationHint: { flexShrink: 1, color: COLORS.muted, fontSize: 10, marginLeft: 8 },
  favoriteRail: { paddingBottom: 10, paddingRight: 4 },
  favoriteCard: {
    width: 154,
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    marginRight: 8,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderColor: COLORS.line,
  },
  favoriteStar: { color: '#D89B32', fontSize: 16, marginRight: 6 },
  favoriteName: { flex: 1, color: COLORS.ink, fontSize: 13, fontWeight: '700' },
  favoriteEmpty: {
    minHeight: 42,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 4,
    marginBottom: 10,
  },
  favoriteEmptyStar: { color: '#C59642', fontSize: 20, marginRight: 8 },
  favoriteEmptyText: { color: COLORS.muted, fontSize: 11 },
  refreshError: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 12,
    marginTop: -13,
    marginBottom: 16,
    borderRadius: 13,
    borderColor: '#E8C7C2',
    borderWidth: 1,
    backgroundColor: '#FFF8F6',
  },
  refreshErrorText: { color: COLORS.red, fontSize: 11, flex: 1, marginRight: 8 },
  searchBox: {
    height: 46,
    backgroundColor: 'transparent',
    borderColor: COLORS.line,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 2,
    marginBottom: 14,
  },
  searchIcon: { color: COLORS.green, fontSize: 26, marginRight: 9, lineHeight: 30 },
  searchInput: { flex: 1, color: COLORS.ink, fontSize: 14, paddingVertical: 0 },
  clearSearch: { color: COLORS.muted, fontSize: 23, paddingHorizontal: 4 },
  stopCard: {
    minHeight: 64,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'transparent',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: COLORS.line,
    paddingHorizontal: 2,
  },
  stopText: { flex: 1, paddingVertical: 10 },
  stopName: { color: COLORS.ink, fontWeight: '700', fontSize: 15 },
  stopSubtext: { color: COLORS.muted, fontSize: 10, marginTop: 3 },
  starButton: { width: 42, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  star: { color: '#9BA69F', fontSize: 23 },
  starSelected: { color: '#D89B32' },
  chevron: { color: '#AAB3AD', fontSize: 26, marginLeft: 5, marginRight: 2 },
  pressed: { opacity: 0.75 },
  centerState: { alignItems: 'center', paddingVertical: 30, paddingHorizontal: 20 },
  stateText: { color: COLORS.muted, fontSize: 12, textAlign: 'center', marginTop: 8, lineHeight: 18 },
  retryButton: {
    backgroundColor: COLORS.green,
    borderRadius: 13,
    paddingHorizontal: 19,
    paddingVertical: 10,
    marginTop: 15,
  },
  retryText: { color: COLORS.green, fontWeight: '700', fontSize: 12 },
  modalSafeArea: { flex: 1, backgroundColor: COLORS.white },
  modalAnimatedContent: { flex: 1 },
  modalHeader: {
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'space-between',
    flexDirection: 'row',
    paddingHorizontal: 18,
  },
  modalClose: { color: COLORS.green, fontSize: 14, fontWeight: '700', minWidth: 42 },
  modalTitle: {
    flex: 1,
    color: COLORS.ink,
    fontSize: 16,
    fontWeight: '800',
    textAlign: 'center',
    marginHorizontal: 8,
  },
  modalHeaderSpacer: { width: 42 },
  detailContent: { paddingHorizontal: 18, paddingBottom: 24 },
  calendarSelector: {
    flexDirection: 'row',
    marginTop: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: COLORS.line,
  },
  calendarButton: {
    flex: 1,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
  },
  calendarButtonSelected: { borderBottomColor: COLORS.green },
  calendarButtonText: { color: COLORS.muted, fontSize: 12, fontWeight: '700' },
  calendarButtonTextSelected: { color: COLORS.green },
  routeChooserRow: { flexDirection: 'row', alignItems: 'stretch', marginTop: 8 },
  routeChooserSelection: {
    flex: 1,
    minHeight: 42,
    alignItems: 'center',
    justifyContent: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: COLORS.line,
  },
  routeChooserSelectionText: { flex: 1 },
  routeChooserLabel: { color: COLORS.ink, fontSize: 13, fontWeight: '700' },
  viewSelector: {
    flexDirection: 'row',
    marginTop: 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: COLORS.line,
  },
  viewSelectorButton: {
    flex: 1,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
  },
  viewSelectorButtonSelected: { borderBottomColor: COLORS.green },
  viewSelectorText: { color: COLORS.muted, fontSize: 12, fontWeight: '700' },
  viewSelectorTextSelected: { color: COLORS.green },
  liveStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 34,
    marginTop: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: COLORS.line,
  },
  liveStatusDot: { width: 7, height: 7, borderRadius: 4, marginRight: 7 },
  liveStatusText: { flex: 1, color: COLORS.muted, fontSize: 10, fontWeight: '600' },
  liveStatusTime: {
    color: COLORS.muted,
    fontSize: 10,
    fontVariant: ['tabular-nums'],
    marginLeft: 8,
  },
  liveErrorText: { color: COLORS.red, fontSize: 10, lineHeight: 15, paddingVertical: 5 },
  inlineLoading: { alignItems: 'center', paddingVertical: 12 },
  errorBox: {
    borderLeftWidth: 2,
    borderColor: '#E8C7C2',
    backgroundColor: '#FFF8F6',
    padding: 10,
    marginVertical: 6,
  },
  errorText: { color: COLORS.red, fontSize: 12, marginBottom: 10 },
  noDepartures: {
    alignItems: 'center',
    paddingVertical: 18,
    marginVertical: 2,
  },
  noDeparturesTitle: { color: COLORS.ink, fontSize: 14, fontWeight: '800' },
  timetableHourHeading: {
    color: COLORS.green,
    fontSize: 15,
    fontWeight: '900',
    fontVariant: ['tabular-nums'],
  },
  timetableHourColumn: { width: 42, flexShrink: 0, paddingTop: 7 },
  timetableNextDay: { color: COLORS.muted, fontSize: 8, fontWeight: '700', marginBottom: 1 },
  timetableHourCurrent: { color: COLORS.orange },
  timetableHourGroup: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: COLORS.line,
  },
  timetableCurrentHour: { backgroundColor: '#F0F6EC' },
  timetableLegendContainer: { marginTop: -4, marginBottom: 8 },
  timetableLegendRail: { flexDirection: 'row', alignItems: 'center', paddingRight: 8 },
  timetableLegendItem: {
    minHeight: 24,
    flexDirection: 'row',
    alignItems: 'center',
    marginRight: 12,
  },
  timetableLegendDot: { width: 7, height: 7, borderRadius: 4, marginRight: 4 },
  timetableLegendMark: { fontSize: 9, fontWeight: '900', marginRight: 3 },
  timetableLegendLabel: { maxWidth: 120, color: COLORS.ink, fontSize: 10, fontWeight: '700' },
  timetableLegendCount: { color: COLORS.muted, fontSize: 9, marginLeft: 3 },
  timetableMinuteGrid: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    columnGap: 5,
    rowGap: 1,
  },
  timetableMinuteTile: {
    width: 42,
    minHeight: 44,
    flexGrow: 0,
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 2,
    paddingVertical: 4,
  },
  timetableMinute: {
    color: COLORS.ink,
    fontSize: 16,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  timetableDestinationMark: { fontSize: 9, fontWeight: '800', lineHeight: 11 },
  timetableMinutePast: { opacity: 0.6 },
  timetableMinutePastText: { color: COLORS.muted },
  timetableMinuteNextText: { color: COLORS.orange, fontWeight: '900' },
  itineraryHeader: { paddingTop: 8, paddingBottom: 8 },
  itineraryRoute: { color: COLORS.muted, fontSize: 11, marginTop: 2 },
  itineraryMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 8,
  },
  itineraryTimeMeta: { flexDirection: 'row', alignItems: 'center' },
  itinerarySummaryTime: {
    color: COLORS.green,
    fontSize: 18,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  itineraryMetaLabel: { color: COLORS.muted, fontSize: 10, marginLeft: 7 },
  itineraryTrackButton: {
    minHeight: 38,
    justifyContent: 'center',
    paddingHorizontal: 12,
    borderRadius: 19,
    backgroundColor: '#FFF2D0',
  },
  itineraryTrackText: { color: '#76500A', fontSize: 12, fontWeight: '800' },
  itineraryRow: {
    minHeight: 58,
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: COLORS.line,
    paddingHorizontal: 2,
    paddingVertical: 8,
  },
  itineraryRowSelected: { backgroundColor: '#EAF2E9' },
  itineraryTimeColumn: { width: 62, marginRight: 10 },
  itineraryTime: { color: COLORS.ink, fontSize: 14, fontWeight: '800', fontVariant: ['tabular-nums'] },
  itineraryTimeLabel: { color: COLORS.muted, fontSize: 8, marginTop: 2 },
  itineraryStopButton: { flex: 1, minHeight: 44, justifyContent: 'center' },
  itineraryStopName: {
    flex: 1,
    color: COLORS.green,
    fontSize: 12,
    fontWeight: '700',
    textDecorationLine: 'underline',
  },
  departureCard: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 68,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: COLORS.line,
    paddingVertical: 10,
    paddingHorizontal: 2,
  },
  departureCardPrimary: { backgroundColor: '#F5F8F3' },
  departureTimeColumn: { width: 64 },
  departureTime: { color: COLORS.ink, fontSize: 17, fontWeight: '800', fontVariant: ['tabular-nums'] },
  departureTimePrimary: { color: COLORS.green, fontSize: 19 },
  nextLabel: { color: COLORS.green, fontSize: 8, fontWeight: '900', letterSpacing: 1.3, marginTop: 2 },
  departureDetails: { flex: 1, marginLeft: 8, marginRight: 8 },
  destination: { color: COLORS.ink, fontSize: 14, fontWeight: '700' },
  routeName: { color: COLORS.muted, fontSize: 10, marginTop: 2 },
  countdown: {
    color: COLORS.green,
    fontSize: 12,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  liveActions: { paddingTop: 11 },
  liveStartButton: {
    backgroundColor: COLORS.green,
    minHeight: 51,
    borderRadius: 16,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 12,
  },
  liveStartText: { color: COLORS.white, fontSize: 13, fontWeight: '800' },
  buttonDisabled: { opacity: 0.45 },
  liveEndButton: { alignItems: 'center', paddingVertical: 12 },
  liveEndText: { color: COLORS.red, fontSize: 12, fontWeight: '700' },
  routeChooserList: { paddingHorizontal: 18, paddingBottom: 24 },
  routeChooserModes: {
    flexDirection: 'row',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: COLORS.line,
  },
  routeChooserModeButton: {
    flex: 1,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
  },
  routeChooserModeButtonSelected: { borderBottomColor: COLORS.green },
  routeChooserModeText: { color: COLORS.muted, fontSize: 12, fontWeight: '700' },
  routeChooserModeTextSelected: { color: COLORS.green },
  allRoutesOption: {
    minHeight: 50,
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: COLORS.line,
    paddingHorizontal: 2,
  },
  routeDirectionOption: { backgroundColor: 'transparent' },
  routeOption: {
    minHeight: 58,
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: COLORS.line,
    paddingHorizontal: 2,
  },
  routeOptionSelected: { borderColor: COLORS.green, backgroundColor: '#F4F7F1' },
  routeOptionText: { flex: 1, marginRight: 10 },
  routeOptionDestination: { color: COLORS.ink, fontSize: 13, fontWeight: '800' },
  routeOptionRoute: { color: COLORS.ink, fontSize: 12, fontWeight: '700' },
  routeOptionDirection: { color: COLORS.muted, fontSize: 10, marginTop: 4 },
  routeOptionCheck: { color: COLORS.green, fontSize: 18, fontWeight: '800' },
  routeChooserEmpty: { color: COLORS.muted, fontSize: 12, textAlign: 'center', padding: 24 },
});
