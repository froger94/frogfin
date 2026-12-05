import type * as NotificationsType from "expo-notifications";
import { useAtomValue } from "jotai";
import { useEffect } from "react";
import { Platform } from "react-native";
import { FROGFIN_PUSH_TOKEN_KEY } from "@/constants/Frogfin";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { registerPushDevice, removePushDevice } from "@/utils/frogfin/push";
import { writeErrorLog, writeInfoLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";

// Left out of TV builds, which show no notifications.
const Notifications = Platform.isTV
  ? null
  : (require("expo-notifications") as typeof NotificationsType);

/**
 * Frogfin: an admin's device receives the broker's account and media request
 * notifications, sent through Frogfin's own Firebase project. The device's FCM
 * token goes to the broker on every start (it can change), and comes back off
 * the list once someone who is not an admin signs in on it.
 */
export const useFrogfinPush = (): void => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const basePath = api?.basePath;
  const accessToken = api?.accessToken;
  const userId = user?.Id;
  const isAdmin = !!user?.Policy?.IsAdministrator;

  useEffect(() => {
    const notifications = Notifications;
    if (!notifications || Platform.OS !== "android") return;
    if (!basePath || !accessToken || !userId) return;
    let stopped = false;

    const register = async (token: string) => {
      try {
        await registerPushDevice(basePath, accessToken, token);
        storage.set(FROGFIN_PUSH_TOKEN_KEY, token);
        writeInfoLog("Frogfin push: device registered");
      } catch (e) {
        writeErrorLog("Frogfin push: registration failed", e);
      }
    };

    if (!isAdmin) {
      const previous = storage.getString(FROGFIN_PUSH_TOKEN_KEY);
      if (previous) {
        void removePushDevice(basePath, accessToken, previous)
          .then(() => storage.remove(FROGFIN_PUSH_TOKEN_KEY))
          .catch((e) => writeErrorLog("Frogfin push: removal failed", e));
      }
      return;
    }

    void (async () => {
      try {
        // Android 13 and later ask; earlier versions answer granted at once.
        const { status } = await notifications.requestPermissionsAsync();
        if (status !== "granted" || stopped) return;
        const { data } = await notifications.getDevicePushTokenAsync();
        if (!stopped && typeof data === "string") await register(data);
      } catch (e) {
        // A build without google-services.json has no Firebase to ask.
        writeErrorLog("Frogfin push: no device token", e);
      }
    })();

    const roll = notifications.addPushTokenListener(({ data }) => {
      if (typeof data === "string") void register(data);
    });
    return () => {
      stopped = true;
      roll.remove();
    };
  }, [basePath, accessToken, userId, isAdmin]);
};
