import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';

interface LiveActivityPayload {
  stopName: string;
  destination: string;
  routeName: string;
  departureTimestamp: number;
}

interface LiveActivityNativeModule {
  isAvailable(): boolean;
  startOrUpdate(
    stopName: string,
    destination: string,
    routeName: string,
    departureTimestamp: number,
  ): Promise<string>;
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
  return nativeModule.startOrUpdate(
    payload.stopName,
    payload.destination,
    payload.routeName,
    payload.departureTimestamp,
  );
}

export async function end() {
  if (!nativeModule) return;
  await nativeModule.end();
}
