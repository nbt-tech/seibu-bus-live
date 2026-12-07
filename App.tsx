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
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  getBusTimetables,
  getBusStops,
  type BusStop,
  type BusTimetable,
} from './src/services/odpt';
import {
  getCalendarForDate,
  getNextDepartures,
  getTimetableDestination,
  getTimetableRoute,
  type Departure,
} from './src/utils/timetable';
import { distanceInMeters } from './src/utils/distance';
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

function stopName(stop: BusStop) {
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

function getServiceLabel(date: Date) {
  const calendar = getCalendarForDate(date);
  if (calendar === 'odpt.Calendar:Saturday') return '土曜ダイヤ';
  if (calendar === 'odpt.Calendar:Holiday') return '休日ダイヤ';
  return '平日ダイヤ';
}

export default function App() {
  const [stops, setStops] = useState<BusStop[]>([]);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [location, setLocation] = useState<Coordinates | null>(null);
  const [locationMessage, setLocationMessage] = useState('現在地を確認しています');
  const [search, setSearch] = useState('');
  const [loadingStops, setLoadingStops] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedStop, setSelectedStop] = useState<BusStop | null>(null);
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
        setLocationMessage('現在地から近い順に表示中');
      } catch {
        if (active) setLocationMessage('現在地を取得できません。検索でバス停を探せます。');
      }
    })();

    return () => {
      active = false;
    };
  }, [loadStops]);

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
    void getBusTimetables(selectedStop.id, serviceCalendar)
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
  }, [selectedStop, serviceCalendar]);

  const stopById = useMemo(() => new Map(stops.map((stop) => [stop.id, stop])), [stops]);
  const favoriteStops = useMemo(
    () => favorites.map((id) => stopById.get(id)).filter((stop): stop is BusStop => Boolean(stop)),
    [favorites, stopById],
  );
  const orderedStops = useMemo(() => {
    const normalizedQuery = search.trim().toLocaleLowerCase();
    const matching = stops.filter((stop) => {
      if (!normalizedQuery) return true;
      return `${stop.name} ${stop.kana} ${stop.id}`
        .toLocaleLowerCase()
        .includes(normalizedQuery);
    });
    if (!location) return matching;
    return matching
      .map((stop) => ({
        stop,
        distance: distanceInMeters(location, {
          latitude: stop.latitude,
          longitude: stop.longitude,
        }),
      }))
      .sort((a, b) => a.distance - b.distance)
      .map(({ stop }) => stop);
  }, [location, search, stops]);

  const departures = useMemo(
    () => (selectedStop ? getNextDepartures(timetables, now, 4) : []),
    [now, selectedStop, timetables],
  );
  const nextDeparture = departures[0];

  const refresh = useCallback(() => {
    setRefreshing(true);
    void loadStops(true);
  }, [loadStops]);

  const toggleFavorite = useCallback(async (stop: BusStop) => {
    setFavorites((current) => {
      const next = current.includes(stop.id)
        ? current.filter((id) => id !== stop.id)
        : [stop.id, ...current];
      void AsyncStorage.setItem(FAVORITES_KEY, JSON.stringify(next)).catch((error: unknown) => {
        Alert.alert('保存できませんでした', 'お気に入りを端末に保存できませんでした。');
        console.warn('お気に入りを保存できませんでした', error);
      });
      return next;
    });
  }, []);

  const showStop = useCallback((stop: BusStop) => {
    setSelectedStop(stop);
  }, []);

  const startOrUpdateLiveActivity = useCallback(async () => {
    if (!selectedStop || !nextDeparture) return;
    try {
      await LiveActivity.startOrUpdate({
        stopName: stopName(selectedStop),
        destination: getTimetableDestination(nextDeparture.timetable),
        routeName: getTimetableRoute(nextDeparture.timetable),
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
    ({ item }: { item: BusStop }) => {
      const isFavorite = favorites.includes(item.id);
      const distance =
        location &&
        distanceInMeters(location, { latitude: item.latitude, longitude: item.longitude });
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
          <Text style={styles.brandTitle}>バス、あと何分？</Text>
        </View>
        <View style={styles.liveBadge}>
          <View style={styles.liveDot} />
          <Text style={styles.liveBadgeText}>LIVE</Text>
        </View>
      </View>

      <View style={styles.hero}>
        <Text style={styles.heroEyebrow}>YOUR NEXT RIDE</Text>
        <Text style={styles.heroTitle}>いつものバス停、{'\n'}すぐ見つかる。</Text>
        <Text style={styles.heroCaption}>{locationMessage}</Text>
        <View style={styles.heroDecoration} />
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
          <Text style={styles.sectionHint}>いつものバス停へすぐアクセス</Text>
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

      <View style={styles.sectionHeader}>
        <View>
          <Text style={styles.sectionTitle}>近くのバス停</Text>
          <Text style={styles.sectionHint}>
            {location ? '現在地から近い順' : '名前・よみがなで検索できます'}
          </Text>
        </View>
        <Text style={styles.sectionCount}>{orderedStops.length} 件</Text>
      </View>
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
              keyExtractor={(item) => `${item.departure.toISOString()}-${item.timetable['@id']}`}
              contentContainerStyle={styles.detailContent}
              ListHeaderComponent={
                <View>
                  <Text style={styles.detailStopName}>{stopName(selectedStop)}</Text>
                  <View style={styles.serviceChip}>
                    <Text style={styles.serviceChipText}>{getServiceLabel(now)}</Text>
                  </View>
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
                  <View style={styles.departureHeader}>
                    <Text style={styles.sectionTitle}>このあとのバス</Text>
                    <Text style={styles.sectionHint}>発車時刻が近い順</Text>
                  </View>
                  {loadingTimetable && (
                    <View style={styles.inlineLoading}>
                      <ActivityIndicator color={COLORS.green} />
                      <Text style={styles.stateText}>時刻表を取得しています</Text>
                    </View>
                  )}
                  {timetableError && (
                    <View style={styles.errorBox}>
                      <Text style={styles.errorText}>{timetableError}</Text>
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
                      <Text style={styles.noDeparturesTitle}>本日の運行は終了しました</Text>
                      <Text style={styles.stateText}>翌日の時刻表は日付が変わると表示されます</Text>
                    </View>
                  )}
                </View>
              }
              renderItem={({ item, index }) => (
                <DepartureRow departure={item} now={now} primary={index === 0} />
              )}
              ListFooterComponent={
                <View style={styles.liveActions}>
                  {Platform.OS === 'ios' && LiveActivity.isAvailable && (
                    <>
                      <Pressable
                        disabled={!nextDeparture}
                        onPress={() => void startOrUpdateLiveActivity()}
                        style={({ pressed }) => [
                          styles.liveStartButton,
                          !nextDeparture && styles.buttonDisabled,
                          pressed && styles.pressed,
                        ]}
                      >
                        <Text style={styles.liveStartText}>
                          {liveActivityActive
                            ? '◉  ライブアクティビティを更新'
                            : '◉  ライブアクティビティで表示'}
                        </Text>
                      </Pressable>
                      {liveActivityActive && (
                        <Pressable onPress={() => void endLiveActivity()} style={styles.liveEndButton}>
                          <Text style={styles.liveEndText}>ライブアクティビティを終了</Text>
                        </Pressable>
                      )}
                    </>
                  )}
                </View>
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
  primary,
}: {
  departure: Departure;
  now: Date;
  primary: boolean;
}) {
  const destination = getTimetableDestination(departure.timetable);
  const route = getTimetableRoute(departure.timetable);
  return (
    <View style={[styles.departureCard, primary && styles.departureCardPrimary]}>
      <View style={styles.departureTimeColumn}>
        <Text style={[styles.departureTime, primary && styles.departureTimePrimary]}>
          {departure.departure.toLocaleTimeString('ja-JP', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          })}
        </Text>
        {primary && <Text style={styles.nextLabel}>NEXT</Text>}
      </View>
      <View style={styles.departureDetails}>
        <Text numberOfLines={1} style={styles.destination}>
          {destination}
        </Text>
        <Text numberOfLines={1} style={styles.routeName}>
          {route}
        </Text>
      </View>
      {primary && (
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
  brandRow: { flexDirection: 'row', alignItems: 'center', paddingTop: 16, paddingBottom: 20 },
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
  brandTitle: { color: COLORS.ink, fontSize: 16, fontWeight: '800', marginTop: 2 },
  liveBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    marginLeft: 'auto',
    backgroundColor: '#E5F0E7',
    borderRadius: 20,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  liveDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#38A56A', marginRight: 6 },
  liveBadgeText: { color: COLORS.green, fontSize: 10, fontWeight: '800', letterSpacing: 1 },
  hero: {
    minHeight: 174,
    overflow: 'hidden',
    borderRadius: 24,
    backgroundColor: COLORS.ink,
    padding: 21,
    marginBottom: 26,
  },
  heroEyebrow: { color: COLORS.lime, fontSize: 10, letterSpacing: 2.4, fontWeight: '800' },
  heroTitle: { color: COLORS.white, fontSize: 25, lineHeight: 34, fontWeight: '800', marginTop: 10 },
  heroCaption: { color: '#C4D1CB', fontSize: 12, marginTop: 10 },
  heroDecoration: {
    position: 'absolute',
    width: 122,
    height: 122,
    borderRadius: 64,
    right: -24,
    bottom: -44,
    borderWidth: 18,
    borderColor: '#31574A',
  },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 13 },
  sectionTitle: { color: COLORS.ink, fontSize: 18, fontWeight: '800' },
  sectionHint: { color: COLORS.muted, fontSize: 11, marginTop: 4 },
  sectionCount: { color: COLORS.green, fontSize: 12, fontWeight: '700' },
  favoriteRail: { paddingBottom: 26, paddingRight: 4 },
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
    marginBottom: 26,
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
  serviceChip: {
    alignSelf: 'flex-start',
    borderRadius: 12,
    backgroundColor: '#E6EFE5',
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginTop: 10,
  },
  serviceChipText: { color: COLORS.green, fontSize: 11, fontWeight: '700' },
  currentTimeCard: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: COLORS.ink,
    paddingHorizontal: 17,
    paddingVertical: 15,
    borderRadius: 17,
    marginTop: 19,
  },
  currentTimeCaption: { color: '#C7D3CE', fontSize: 12 },
  currentTime: { color: COLORS.lime, fontSize: 20, fontWeight: '800', fontVariant: ['tabular-nums'] },
  departureHeader: { marginTop: 26, marginBottom: 13 },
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
  buttonDisabled: { opacity: 0.45 },
  liveEndButton: { alignItems: 'center', paddingVertical: 15 },
  liveEndText: { color: COLORS.red, fontSize: 12, fontWeight: '700' },
});
