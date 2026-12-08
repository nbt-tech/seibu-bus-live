import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';

interface LiveActivityPayload {
  stopName: string;
  departures: LiveActivityDeparture[];
}

interface LiveActivityDeparture {
  destination: string;
  routeName: string;
  departureTimestamp: number;
}

interface LiveActivityNativeModule {
  isAvailable(): boolean;
  startOrUpdate(stopName: string, departuresJson: string): Promise<string>;
  end(): Promise<void>;
}

const nativeModule = Platform.OS === 'ios'
  ? requireOptionalNativeModule<LiveActivityNativeModule>('LiveActivity')
  : null;

export const isAvailable = nativeModule?.isAvailable() ?? false;

export async function startOrUpdate(payload: LiveActivityPayload) {
  if (!nativeModule || !isAvailable) {
    throw new Error('ライブアクティビティはiOS 16.2以降の対応端末で利用できます。');
  }
  if (payload.departures.length === 0) {
    throw new Error('追跡するバスがありません。');
  }
  return nativeModule.startOrUpdate(payload.stopName, JSON.stringify(payload.departures));
}

export async function end() {
  if (!nativeModule) return;
  await nativeModule.end();
}
