import { StatusBar } from 'expo-status-bar';
import * as Location from 'expo-location';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  getBusTimetablesForStops,
  getBusStops,
  type BusStop,
  type BusTimetable,
} from './src/services/odpt';
import {
  CALENDAR_OPTIONS,
  getCalendarForDate,
  getDepartureDestination,
  getDepartureRoute,
  getDeparturesForChoice,
  getTimetableChoices,
  getTimetableDepartures,
  getTimetableDirection,
  type Departure,
} from './src/utils/timetable';
import { distanceInMeters } from './src/utils/distance';
import { groupBusStops, type BusStopGroup } from './src/utils/busStops';
import type { OdptCalendar } from './src/types/odpt';
import * as LiveActivity from './modules/live-activity';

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

type Coordinates = { latitude: number; longitude: number };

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

export default function App() {
  const [stops, setStops] = useState<BusStop[]>([]);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [location, setLocation] = useState<Coordinates | null>(null);
  const [locationMessage, setLocationMessage] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [loadingStops, setLoadingStops] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedStop, setSelectedStop] = useState<BusStopGroup | null>(null);
  const [selectedCalendar, setSelectedCalendar] = useState<OdptCalendar>(() =>
    getCalendarForDate(new Date()),
  );
  const [selectedRouteKey, setSelectedRouteKey] = useState('all');
  const [selectedView, setSelectedView] = useState<'next' | 'timetable'>('next');
  const [timetables, setTimetables] = useState<BusTimetable[]>([]);
  const [loadingTimetable, setLoadingTimetable] = useState(false);
  const [timetableError, setTimetableError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [liveActivityActive, setLiveActivityActive] = useState(false);
  const serviceCalendar = getCalendarForDate(now);

  const loadStops = useCallback(async (force = false) => {
    setLoadError(null);
    setLoadingStops(true);
    try {
      setStops(await getBusStops(force));
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'バス停を取得できませんでした');
    } finally {
      setLoadingStops(false);
      setRefreshing(false);
    }
  }, []);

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
        console.warn('お気に入りを読み込めませんでした', error);
      });

    let active = true;
    void (async () => {
      try {
        const permission = await Location.requestForegroundPermissionsAsync();
        if (!active) return;
        if (permission.status !== 'granted') {
          setLocationMessage('位置情報が許可されていません。検索でバス停を探せます。');
          return;
        }
        const current = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        });
        if (!active) return;
        setLocation({
          latitude: current.coords.latitude,
          longitude: current.coords.longitude,
        });
        setLocationMessage(null);
      } catch {
        if (active) setLocationMessage('現在地を取得できません。検索でバス停を探せます。');
      }
    })();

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
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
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
    void getBusTimetablesForStops(selectedStop.poleIds, selectedCalendar)
      .then((items) => {
        if (active) setTimetables(items);
      })
      .catch((error: unknown) => {
        if (active) {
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

  const stopGroups = useMemo(() => groupBusStops(stops), [stops]);
  const favoriteStops = useMemo(
    () =>
      stopGroups
        .filter((group) => group.poleIds.some((id) => favorites.includes(id)))
        .sort(
          (a, b) =>
            favorites.findIndex((id) => a.poleIds.includes(id)) -
            favorites.findIndex((id) => b.poleIds.includes(id)),
        ),
    [favorites, stopGroups],
  );
  const orderedStops = useMemo(() => {
    const normalizedQuery = search.trim().toLocaleLowerCase();
    const matching = stopGroups.filter((stop) => {
      if (!normalizedQuery) return true;
      return `${stop.name} ${stop.kana} ${stop.poleIds.join(' ')}`
        .toLocaleLowerCase()
        .includes(normalizedQuery);
    });
    if (!location) return matching;
    return matching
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
  }, [location, search, stopGroups]);

  const timetableChoices = useMemo(() => getTimetableChoices(timetables), [timetables]);
  const serviceYear = now.getFullYear();
  const serviceMonth = now.getMonth();
  const serviceDay = now.getDate();
  const serviceDate = useMemo(
    () => new Date(serviceYear, serviceMonth, serviceDay),
    [serviceDay, serviceMonth, serviceYear],
  );
  const timetableDepartures = useMemo(
    () => (selectedStop ? getTimetableDepartures(timetables, serviceDate) : []),
    [selectedStop, serviceDate, timetables],
  );
  const timetableDiagnostics = useMemo(() => {
    let timetableObjects = 0;
    let departureTimes = 0;
    const calendars = new Set<string>();

    for (const timetable of timetables) {
      const calendar = timetable['odpt:calendar'];
      if (typeof calendar === 'string') calendars.add(calendar);
      else if (calendar?.['@id']) calendars.add(calendar['@id']);

      const objects = timetable['odpt:busstopPoleTimetableObject'] || [];
      timetableObjects += objects.length;
      departureTimes += objects.filter((item) => Boolean(item['odpt:departureTime'])).length;
    }

    return {
      timetableObjects,
      departureTimes,
      calendars: [...calendars].join(', ') || 'なし',
    };
  }, [timetables]);
  const filteredDepartures = useMemo(
    () => getDeparturesForChoice(timetableDepartures, selectedRouteKey),
    [selectedRouteKey, timetableDepartures],
  );
  const nextDepartures = useMemo(
    () =>
      filteredDepartures
        .filter(({ departure }) => departure.getTime() >= now.getTime())
        .slice(0, 4),
    [filteredDepartures, now],
  );
  const departures = selectedView === 'timetable' ? filteredDepartures : nextDepartures;
  const nextDeparture = nextDepartures[0];
  const isCurrentCalendar = selectedCalendar === serviceCalendar;

  const refresh = useCallback(() => {
    setRefreshing(true);
    void loadStops(true);
  }, [loadStops]);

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
    setSelectedCalendar(getCalendarForDate(new Date()));
    setSelectedRouteKey('all');
    setSelectedView('next');
    setSelectedStop(stop);
  }, []);

  const startOrUpdateLiveActivity = useCallback(async () => {
    if (!selectedStop || !nextDeparture) return;
    try {
      await LiveActivity.startOrUpdate({
        stopName: stopName(selectedStop),
        destination: getDepartureDestination(nextDeparture),
        routeName: getDepartureRoute(nextDeparture),
        departureTimestamp: nextDeparture.departure.getTime(),
      });
      setLiveActivityActive(true);
    } catch (error) {
      Alert.alert(
        'ライブアクティビティを開始できません',
        error instanceof Error ? error.message : 'iOS 16.2以降の実機でお試しください。',
      );
    }
  }, [nextDeparture, selectedStop]);

  const endLiveActivity = useCallback(async () => {
    try {
      await LiveActivity.end();
      setLiveActivityActive(false);
    } catch (error) {
      Alert.alert(
        'ライブアクティビティを終了できません',
        error instanceof Error ? error.message : 'もう一度お試しください。',
      );
    }
  }, []);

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
          accessibilityRole="button"
          onPress={() => showStop(item)}
          style={({ pressed }) => [styles.stopCard, pressed && styles.pressed]}
        >
          <View style={styles.stopIcon}>
            <Text style={styles.stopIconText}>BUS</Text>
          </View>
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

  const listHeader = (
    <View>
      <View style={styles.brandRow}>
        <View style={styles.brandMark}>
          <Text style={styles.brandMarkText}>S</Text>
        </View>
        <View>
          <Text style={styles.brandEyebrow}>SEIBU BUS</Text>
          <Text style={styles.brandTitle}>バス停を探す</Text>
        </View>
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
        <View>
          <Text style={styles.sectionTitle}>お気に入り</Text>
        </View>
        <Text style={styles.sectionCount}>{favoriteStops.length} 件</Text>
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
              <Text style={styles.favoriteCaption}>タップして時刻表へ</Text>
            </Pressable>
          )}
        />
      ) : (
        <View style={styles.favoriteEmpty}>
          <Text style={styles.favoriteEmptyStar}>☆</Text>
          <Text style={styles.favoriteEmptyText}>バス停の ☆ をタップして登録</Text>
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
        <View>
          <Text style={styles.sectionTitle}>近くのバス停</Text>
          <Text style={styles.sectionHint}>
            {location
              ? '現在地から近い順'
              : locationMessage || '位置情報なしでも検索できます'}
          </Text>
        </View>
        <Text style={styles.sectionCount}>{orderedStops.length} 件</Text>
      </View>
    </View>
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
              <Text style={styles.stateText}>西武バスの停留所を読み込んでいます</Text>
            </View>
          ) : loadError ? (
            <View style={styles.centerState}>
              <Text style={styles.errorTitle}>データを読み込めませんでした</Text>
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
        refreshControl={
          <RefreshControl
            colors={[COLORS.green]}
            onRefresh={refresh}
            refreshing={refreshing}
            tintColor={COLORS.green}
          />
        }
        initialNumToRender={12}
        maxToRenderPerBatch={12}
        windowSize={7}
        keyboardShouldPersistTaps="handled"
      />
      <Modal
        animationType="slide"
        onRequestClose={() => setSelectedStop(null)}
        presentationStyle={Platform.OS === 'ios' ? 'pageSheet' : 'fullScreen'}
        visible={selectedStop !== null}
      >
        <SafeAreaView style={styles.modalSafeArea}>
          <View style={styles.modalHeader}>
            <Pressable accessibilityLabel="閉じる" onPress={() => setSelectedStop(null)}>
              <Text style={styles.modalClose}>閉じる</Text>
            </Pressable>
            <Text style={styles.modalEyebrow}>BUS TIMETABLE</Text>
            <View style={styles.modalHeaderSpacer} />
          </View>
          {selectedStop && (
            <FlatList
              data={departures}
              keyExtractor={(item, index) =>
                `${item.departure.toISOString()}-${item.timetable['@id']}-${index}`
              }
              contentContainerStyle={styles.detailContent}
              ListHeaderComponent={
                <View>
                  <Text style={styles.detailStopName}>{stopName(selectedStop)}</Text>
                  {selectedStop.poleIds.length > 1 && (
                    <Text style={styles.stopGroupHint}>
                      {selectedStop.poleIds.length}か所の乗り場をまとめています
                    </Text>
                  )}
                  <View style={styles.calendarSelector}>
                    {CALENDAR_OPTIONS.map((option) => {
                      const selected = selectedCalendar === option.calendar;
                      return (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ selected }}
                          key={option.calendar}
                          onPress={() => {
                            setSelectedCalendar(option.calendar);
                            setSelectedRouteKey('all');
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
                  <Text style={styles.filterTitle}>行き先・系統・方面</Text>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.routeFilterRail}
                  >
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ selected: selectedRouteKey === 'all' }}
                      onPress={() => setSelectedRouteKey('all')}
                      style={[
                        styles.routeFilterChip,
                        selectedRouteKey === 'all' && styles.routeFilterChipSelected,
                      ]}
                    >
                      <Text
                        style={[
                          styles.routeFilterText,
                          selectedRouteKey === 'all' && styles.routeFilterTextSelected,
                        ]}
                      >
                        すべて
                      </Text>
                    </Pressable>
                    {timetableChoices.map((choice) => {
                      const selected = selectedRouteKey === choice.key;
                      return (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ selected }}
                          key={choice.key}
                          onPress={() => setSelectedRouteKey(choice.key)}
                          style={[
                            styles.routeFilterChip,
                            selected && styles.routeFilterChipSelected,
                          ]}
                        >
                          <Text
                            numberOfLines={1}
                            style={[
                              styles.routeFilterText,
                              selected && styles.routeFilterTextSelected,
                            ]}
                          >
                            {choice.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </ScrollView>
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
                        時刻表だけ
                      </Text>
                    </Pressable>
                  </View>
                  {selectedView === 'next' && (
                    <View style={styles.currentTimeCard}>
                      <Text style={styles.currentTimeCaption}>現在時刻</Text>
                      <Text style={styles.currentTime}>
                        {now.toLocaleTimeString('ja-JP', {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                          hour12: false,
                        })}
                      </Text>
                    </View>
                  )}
                  <View style={styles.departureHeader}>
                    <Text style={styles.sectionTitle}>
                      {selectedView === 'timetable' ? '時刻表' : 'このあとのバス'}
                    </Text>
                    <Text style={styles.sectionHint}>
                      {selectedView === 'timetable'
                        ? `${departures.length}便・発車時刻順`
                        : '発車時刻が近い順'}
                    </Text>
                  </View>
                  {loadingTimetable && (
                    <View style={styles.inlineLoading}>
                      <ActivityIndicator color={COLORS.green} />
                      <Text style={styles.stateText}>時刻表を取得しています</Text>
                    </View>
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
                  {!loadingTimetable && !timetableError && departures.length === 0 && (
                    <View style={styles.noDepartures}>
                      <Text style={styles.noDeparturesTitle}>
                        {selectedView === 'timetable'
                          ? '時刻表が見つかりません'
                          : timetableDepartures.length > 0
                            ? '本日このあとの発車はありません'
                            : 'この曜日区分の発車はありません'}
                      </Text>
                      <Text style={styles.stateText}>
                        {selectedView === 'timetable'
                          ? '曜日区分や方面を切り替えてご確認ください'
                          : '時刻表だけの表示で本日の全便を確認できます'}
                      </Text>
                      <Text selectable style={styles.stateText}>
                        {`診断: ODPT ${timetables.length}件 / 時刻表object ${timetableDiagnostics.timetableObjects}件 / 発車時刻 ${timetableDiagnostics.departureTimes}件 / calendar ${timetableDiagnostics.calendars}`}
                      </Text>
                    </View>
                  )}
                </View>
              }
              renderItem={({ item, index }) => (
                <DepartureRow
                  departure={item}
                  now={now}
                  showCountdown={selectedView === 'next' && index === 0}
                />
              )}
              ListFooterComponent={
                selectedView === 'next' && Platform.OS === 'ios' && LiveActivity.isAvailable ? (
                  <View style={styles.liveActions}>
                    <Pressable
                      disabled={!nextDeparture || !isCurrentCalendar}
                      onPress={() => void startOrUpdateLiveActivity()}
                      style={({ pressed }) => [
                        styles.liveStartButton,
                        (!nextDeparture || !isCurrentCalendar) && styles.buttonDisabled,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text style={styles.liveStartText}>
                        {liveActivityActive
                          ? '◉  ライブアクティビティを更新'
                          : '◉  ライブアクティビティで表示'}
                      </Text>
                    </Pressable>
                    {!isCurrentCalendar && (
                      <Text style={styles.liveUnavailableHint}>
                        ライブアクティビティは本日の曜日区分で利用できます
                      </Text>
                    )}
                    {liveActivityActive && (
                      <Pressable onPress={() => void endLiveActivity()} style={styles.liveEndButton}>
                        <Text style={styles.liveEndText}>ライブアクティビティを終了</Text>
                      </Pressable>
                    )}
                  </View>
                ) : undefined
              }
            />
          )}
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

function DepartureRow({
  departure,
  now,
  showCountdown,
}: {
  departure: Departure;
  now: Date;
  showCountdown: boolean;
}) {
  const destination = getDepartureDestination(departure);
  const route = getDepartureRoute(departure);
  const direction = getTimetableDirection(departure.timetable);
  const nextDay =
    departure.departure.getFullYear() !== now.getFullYear() ||
    departure.departure.getMonth() !== now.getMonth() ||
    departure.departure.getDate() !== now.getDate();
  return (
    <View
      style={[
        styles.departureCard,
        showCountdown && styles.departureCardPrimary,
        !showCountdown && styles.departureCardTimetable,
      ]}
    >
      <View style={styles.departureTimeColumn}>
        <Text style={[styles.departureTime, showCountdown && styles.departureTimePrimary]}>
          {nextDay ? '翌 ' : ''}
          {departure.departure.toLocaleTimeString('ja-JP', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          })}
        </Text>
        {showCountdown && <Text style={styles.nextLabel}>NEXT</Text>}
      </View>
      <View style={styles.departureDetails}>
        <Text numberOfLines={1} style={styles.destination}>
          {destination}
        </Text>
        <Text numberOfLines={1} style={styles.routeName}>
          {[route, direction === '方面情報なし' ? null : direction].filter(Boolean).join(' ・ ')}
        </Text>
      </View>
      {showCountdown && (
        <View style={styles.countdownChip}>
          <Text style={styles.countdown}>{formatCountdown(departure.departure.getTime() - now.getTime())}</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: COLORS.paper },
  listContent: { paddingHorizontal: 20, paddingBottom: 36 },
  brandRow: { flexDirection: 'row', alignItems: 'center', paddingTop: 8, paddingBottom: 15 },
  brandMark: {
    width: 42,
    height: 42,
    borderRadius: 14,
    backgroundColor: COLORS.green,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 11,
  },
  brandMarkText: { color: COLORS.lime, fontSize: 24, fontWeight: '900' },
  brandEyebrow: { color: COLORS.green, fontSize: 10, fontWeight: '800', letterSpacing: 2 },
  brandTitle: { color: COLORS.ink, fontSize: 17, fontWeight: '800', marginTop: 2 },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 13 },
  sectionTitle: { color: COLORS.ink, fontSize: 18, fontWeight: '800' },
  sectionHint: { color: COLORS.muted, fontSize: 11, marginTop: 4 },
  sectionCount: { color: COLORS.green, fontSize: 12, fontWeight: '700' },
  favoriteRail: { paddingBottom: 16, paddingRight: 4 },
  favoriteCard: {
    width: 158,
    minHeight: 96,
    borderRadius: 17,
    backgroundColor: COLORS.white,
    padding: 13,
    marginRight: 10,
    borderWidth: 1,
    borderColor: COLORS.line,
  },
  favoriteStar: { color: '#D89B32', fontSize: 16, marginBottom: 5 },
  favoriteName: { color: COLORS.ink, fontSize: 13, fontWeight: '800' },
  favoriteCaption: { color: COLORS.muted, fontSize: 10, marginTop: 5 },
  favoriteEmpty: {
    minHeight: 61,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 15,
    borderWidth: 1,
    borderColor: COLORS.line,
    borderStyle: 'dashed',
    paddingHorizontal: 15,
    marginBottom: 16,
  },
  favoriteEmptyStar: { color: '#C59642', fontSize: 24, marginRight: 10 },
  favoriteEmptyText: { color: COLORS.muted, fontSize: 12 },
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
    height: 50,
    backgroundColor: COLORS.white,
    borderColor: COLORS.line,
    borderWidth: 1,
    borderRadius: 15,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    marginBottom: 10,
  },
  searchIcon: { color: COLORS.green, fontSize: 26, marginRight: 9, lineHeight: 30 },
  searchInput: { flex: 1, color: COLORS.ink, fontSize: 14, paddingVertical: 0 },
  clearSearch: { color: COLORS.muted, fontSize: 23, paddingHorizontal: 4 },
  stopCard: {
    minHeight: 75,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.white,
    borderRadius: 17,
    borderWidth: 1,
    borderColor: COLORS.line,
    paddingHorizontal: 12,
    marginBottom: 9,
  },
  stopIcon: {
    height: 42,
    width: 42,
    borderRadius: 14,
    backgroundColor: '#EAF2E9',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  stopIconText: { fontSize: 9, fontWeight: '900', color: COLORS.green, letterSpacing: 0.3 },
  stopText: { flex: 1, paddingVertical: 12 },
  stopName: { color: COLORS.ink, fontWeight: '700', fontSize: 14 },
  stopSubtext: { color: COLORS.muted, fontSize: 11, marginTop: 5 },
  starButton: { width: 34, alignItems: 'center', justifyContent: 'center' },
  star: { color: '#9BA69F', fontSize: 23 },
  starSelected: { color: '#D89B32' },
  chevron: { color: '#AAB3AD', fontSize: 26, marginLeft: 5, marginRight: 2 },
  pressed: { opacity: 0.75 },
  centerState: { alignItems: 'center', paddingVertical: 30, paddingHorizontal: 20 },
  stateText: { color: COLORS.muted, fontSize: 12, textAlign: 'center', marginTop: 8, lineHeight: 18 },
  errorTitle: { color: COLORS.red, fontSize: 15, fontWeight: '800' },
  retryButton: {
    backgroundColor: COLORS.green,
    borderRadius: 13,
    paddingHorizontal: 19,
    paddingVertical: 10,
    marginTop: 15,
  },
  retryText: { color: COLORS.green, fontWeight: '700', fontSize: 12 },
  modalSafeArea: { flex: 1, backgroundColor: COLORS.paper },
  modalHeader: {
    height: 54,
    alignItems: 'center',
    justifyContent: 'space-between',
    flexDirection: 'row',
    paddingHorizontal: 20,
  },
  modalClose: { color: COLORS.green, fontSize: 13, fontWeight: '700' },
  modalEyebrow: { color: COLORS.muted, fontSize: 10, fontWeight: '800', letterSpacing: 1.8 },
  modalHeaderSpacer: { width: 35 },
  detailContent: { paddingHorizontal: 20, paddingBottom: 28 },
  detailStopName: { color: COLORS.ink, fontSize: 26, fontWeight: '900', marginTop: 8 },
  stopGroupHint: { color: COLORS.muted, fontSize: 11, marginTop: 5 },
  calendarSelector: { flexDirection: 'row', marginTop: 18, backgroundColor: '#E9EEE7', borderRadius: 13, padding: 4 },
  calendarButton: { flex: 1, alignItems: 'center', borderRadius: 10, paddingVertical: 9 },
  calendarButtonSelected: { backgroundColor: COLORS.green },
  calendarButtonText: { color: COLORS.muted, fontSize: 12, fontWeight: '700' },
  calendarButtonTextSelected: { color: COLORS.white },
  filterTitle: { color: COLORS.ink, fontSize: 12, fontWeight: '700', marginTop: 18, marginBottom: 8 },
  routeFilterRail: { paddingRight: 8 },
  routeFilterChip: {
    maxWidth: 260,
    borderRadius: 13,
    borderWidth: 1,
    borderColor: COLORS.line,
    backgroundColor: COLORS.white,
    paddingHorizontal: 12,
    paddingVertical: 9,
    marginRight: 7,
  },
  routeFilterChipSelected: { borderColor: COLORS.green, backgroundColor: '#EAF2E9' },
  routeFilterText: { color: COLORS.muted, fontSize: 11, fontWeight: '700' },
  routeFilterTextSelected: { color: COLORS.green },
  viewSelector: {
    flexDirection: 'row',
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.line,
    borderRadius: 14,
    padding: 4,
    marginTop: 17,
  },
  viewSelectorButton: { flex: 1, alignItems: 'center', borderRadius: 10, paddingVertical: 10 },
  viewSelectorButtonSelected: { backgroundColor: COLORS.ink },
  viewSelectorText: { color: COLORS.muted, fontSize: 12, fontWeight: '700' },
  viewSelectorTextSelected: { color: COLORS.white },
  currentTimeCard: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: COLORS.ink,
    paddingHorizontal: 17,
    paddingVertical: 15,
    borderRadius: 17,
    marginTop: 14,
  },
  currentTimeCaption: { color: '#C7D3CE', fontSize: 12 },
  currentTime: { color: COLORS.lime, fontSize: 20, fontWeight: '800', fontVariant: ['tabular-nums'] },
  departureHeader: { marginTop: 20, marginBottom: 13 },
  inlineLoading: { alignItems: 'center', paddingVertical: 20 },
  errorBox: {
    borderRadius: 14,
    borderColor: '#E8C7C2',
    borderWidth: 1,
    backgroundColor: '#FFF8F6',
    padding: 14,
    marginVertical: 8,
  },
  errorText: { color: COLORS.red, fontSize: 12, marginBottom: 10 },
  noDepartures: {
    alignItems: 'center',
    borderRadius: 16,
    backgroundColor: COLORS.white,
    padding: 22,
    marginVertical: 4,
  },
  noDeparturesTitle: { color: COLORS.ink, fontSize: 14, fontWeight: '800' },
  departureCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.white,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.line,
    paddingVertical: 13,
    paddingHorizontal: 13,
    marginBottom: 9,
  },
  departureCardPrimary: { borderColor: '#A9C6AC', backgroundColor: '#F0F6EC' },
  departureCardTimetable: { borderRadius: 12, borderColor: '#EDF0EB', paddingVertical: 11, marginBottom: 6 },
  departureTimeColumn: { width: 61 },
  departureTime: { color: COLORS.ink, fontSize: 17, fontWeight: '800', fontVariant: ['tabular-nums'] },
  departureTimePrimary: { color: COLORS.green, fontSize: 19 },
  nextLabel: { color: COLORS.green, fontSize: 8, fontWeight: '900', letterSpacing: 1.3, marginTop: 2 },
  departureDetails: { flex: 1, marginLeft: 6 },
  destination: { color: COLORS.ink, fontSize: 13, fontWeight: '700' },
  routeName: { color: COLORS.muted, fontSize: 10, marginTop: 4 },
  countdownChip: { backgroundColor: COLORS.green, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 7 },
  countdown: { color: COLORS.white, fontSize: 10, fontWeight: '800', fontVariant: ['tabular-nums'] },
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
  liveUnavailableHint: { color: COLORS.muted, fontSize: 11, textAlign: 'center', marginTop: 8 },
  buttonDisabled: { opacity: 0.45 },
  liveEndButton: { alignItems: 'center', paddingVertical: 15 },
  liveEndText: { color: COLORS.red, fontSize: 12, fontWeight: '700' },
});
