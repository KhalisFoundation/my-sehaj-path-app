import { PermissionsAndroid, Platform } from 'react-native';
import {
  getInitialNotification,
  getMessaging,
  getToken,
  onNotificationOpenedApp,
  onTokenRefresh,
  type FirebaseMessagingTypes,
} from '@react-native-firebase/messaging';
import notifee, {
  AndroidImportance,
  AuthorizationStatus as NotifeeAuthorizationStatus,
  EventType,
} from '@notifee/react-native';
import { pushControllerRegister, pushControllerRemove } from '@api/generated/sdk.gen';
import NetInfo from '@react-native-community/netinfo';
import { logBreadcrumb, recordError } from './crashlytics';
import {
  emitPushTap,
  flushPendingPushTaps,
  subscribePushTap,
  type PushTapEvent,
} from './pushEvents';

const CHANNEL_ID = 'general';
const INITIAL_NOTIFICATION_RETRY_DELAY_MS = 250;
const INITIAL_NOTIFICATION_MAX_RETRIES = 8;

// Preserve the previous lazy initialization timing: this module is imported by
// many screens, but Firebase Messaging is only needed when one of the push
// flows actually runs.
const getDefaultMessaging = () => getMessaging();

const ensureAndroidNotificationChannel = async (): Promise<void> => {
  if (Platform.OS !== 'android') {
    return;
  }

  await notifee.createChannel({
    id: CHANNEL_ID,
    name: 'Notifications',
    importance: AndroidImportance.HIGH,
    sound: 'default',
    vibration: true,
    lights: true,
  });
};

type NotificationData = Record<string, unknown>;

const asText = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined;

const normaliseNotificationType = (value: string): string =>
  value
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, '-');

/**
 * Android can deliver the notification block separately from the FCM data
 * block. Keep the turn classification tolerant of the casing/key spelling
 * used by older senders, while retaining the canonical event names inside
 * the app.
 */
export const isTurnNotificationType = (value: unknown): boolean => {
  const text = asText(value);
  if (!text) {
    return false;
  }
  const normalised = normaliseNotificationType(text);
  return (
    normalised === 'sehaj-path-turn-updated' ||
    normalised === 'sehaj-path-turn-cancelled' ||
    normalised === 'sehaj-path-turn-reminder' ||
    normalised === 'sehaj-path-turn-booked' ||
    normalised === 'turn-updated' ||
    normalised === 'turn-cancelled' ||
    normalised === 'turn-reminder' ||
    normalised === 'turn-booked'
  );
};

/** A removal does not have a readable path any more, so its tap returns Home. */
export const isPathMembershipRemovedNotificationType = (value: unknown): boolean => {
  const text = asText(value);
  if (!text) {
    return false;
  }
  const normalised = normaliseNotificationType(text);
  return (
    normalised === 'sehaj-path-membership-removed' ||
    normalised === 'path-membership-removed' ||
    normalised === 'membership-removed'
  );
};

/**
 * Fallback for Android system-rendered notifications where a legacy FCM
 * sender omitted notificationType from the delivered data. The turn title is
 * deliberately narrow so unrelated dashboard notifications are unaffected.
 */
const inferTurnNotificationType = (data: NotificationData): string | undefined => {
  const candidates = [data.title, data.body].map(asText).filter(Boolean) as string[];
  const text = candidates.join(' ').toLowerCase();
  if (/sehaj\s+path.*turn.*updated|turn.*updated/.test(text)) {
    return 'sehaj-path-turn-updated';
  }
  if (
    /sehaj\s+path.*turn.*(deleted|removed|cancelled)|turn.*(deleted|removed|cancelled)/.test(text)
  ) {
    return 'sehaj-path-turn-cancelled';
  }
  if (/sehaj\s+path.*turn.*(coming|start)|turn.*(coming|start)/.test(text)) {
    return 'sehaj-path-turn-reminder';
  }
  return undefined;
};

const createPushTapEvent = (data: NotificationData | undefined, id?: string): PushTapEvent => {
  const normalizedData: Record<string, unknown> = data ?? {};
  const pathId = [
    normalizedData.sehajPathId,
    normalizedData.pathId,
    normalizedData.groupId,
    normalizedData.sehaj_path_id,
    normalizedData.path_id,
  ]
    .map(asText)
    .find((value): value is string => value !== undefined);
  const rawType = [
    normalizedData.type,
    normalizedData.notificationType,
    normalizedData.notification_type,
    normalizedData.notificationtype,
    normalizedData.event,
    normalizedData.kind,
  ]
    .map(asText)
    .find((value): value is string => value !== undefined);
  const type =
    rawType !== undefined && isTurnNotificationType(rawType)
      ? normaliseNotificationType(rawType)
      : rawType ?? inferTurnNotificationType(normalizedData);

  return { id, pathId, type, data: normalizedData };
};

const emitRemoteMessageTap = (message: FirebaseMessagingTypes.RemoteMessage): void => {
  const data = {
    ...(message.data ?? {}),
    ...(message.notification?.title !== undefined && message.data?.title === undefined
      ? { title: message.notification.title }
      : {}),
    ...(message.notification?.body !== undefined && message.data?.body === undefined
      ? { body: message.notification.body }
      : {}),
  };
  emitPushTap(createPushTapEvent(data, message.messageId));
};

let tapHandlersRegistered = false;

/**
 * On an Android cold start, index.js can run before the Activity exposing the
 * notification intent is ready. Firebase reports `null` in that short window.
 * Retry for two seconds so a tap cannot be turned into a plain Home launch.
 */
const readInitialRemoteNotification = (attempt = 0): void => {
  getInitialNotification(getDefaultMessaging())
    .then((message) => {
      if (message !== null) {
        emitRemoteMessageTap(message);
        return;
      }
      if (attempt < INITIAL_NOTIFICATION_MAX_RETRIES) {
        setTimeout(
          () => readInitialRemoteNotification(attempt + 1),
          INITIAL_NOTIFICATION_RETRY_DELAY_MS
        );
      }
    })
    .catch((error) => recordError(error, 'push: initial notification failed'));
};

const readInitialNotifeeNotification = (attempt = 0): void => {
  // Notifee notifications are local notifications and therefore never appear
  // in FCM's initial-message API. Keep this separate cold-start check so a
  // press on a foreground-created notification is routed exactly as before.
  notifee
    .getInitialNotification()
    .then((initialNotification) => {
      if (initialNotification?.notification !== undefined) {
        emitPushTap(
          createPushTapEvent(
            initialNotification.notification.data,
            initialNotification.notification.id
          )
        );
        return;
      }
      if (attempt < INITIAL_NOTIFICATION_MAX_RETRIES) {
        setTimeout(
          () => readInitialNotifeeNotification(attempt + 1),
          INITIAL_NOTIFICATION_RETRY_DELAY_MS
        );
      }
    })
    .catch((error) => recordError(error, 'push: initial Notifee notification failed'));
};

/**
 * Registers all native notification-open entry points. This is called from
 * index.js so presses are captured even when the app is cold-started, while
 * pushEvents buffers them until the relevant screen is mounted.
 */
export const registerPushNotificationTapHandlers = (): void => {
  if (tapHandlersRegistered) {
    return;
  }
  tapHandlersRegistered = true;

  try {
    onNotificationOpenedApp(getDefaultMessaging(), emitRemoteMessageTap);
    readInitialRemoteNotification();
  } catch (error) {
    recordError(error, 'push: notification-open handler registration failed');
  }

  try {
    notifee.onForegroundEvent((event) => {
      if (event.type !== EventType.PRESS && event.type !== EventType.ACTION_PRESS) {
        return;
      }
      const { notification } = event.detail;
      if (notification !== undefined) {
        emitPushTap(createPushTapEvent(notification.data, notification.id));
      }
    });
    readInitialNotifeeNotification();
  } catch (error) {
    recordError(error, 'push: Notifee-open handler registration failed');
  }
};

export { flushPendingPushTaps, subscribePushTap };

export const displayPushMessage = async (
  message: FirebaseMessagingTypes.RemoteMessage
): Promise<void> => {
  try {
    const titleValue = message.data?.title ?? message.notification?.title;
    const bodyValue = message.data?.body ?? message.notification?.body;
    const title = typeof titleValue === 'string' ? titleValue : undefined;
    const body = typeof bodyValue === 'string' ? bodyValue : undefined;
    if (!title && !body) {
      return;
    }

    await ensureAndroidNotificationChannel();

    const androidNotification = () => {
      if (Platform.OS !== 'android') {
        return undefined;
      }
      return {
        channelId: CHANNEL_ID,
        smallIcon: 'ic_stat_sehaj',
        sound: 'default' as const,
        pressAction: { id: 'default' },
      };
    };

    await notifee.displayNotification({
      title: title ?? 'Khalis',
      body: body ?? '',
      // Notifee owns the foreground notification that is later pressed. Keep
      // the visible title/body in its data as well, otherwise the tap event
      // only carries the route/type and the app cannot build a useful
      // membership-removal dialog.
      data: {
        ...(message.data ?? {}),
        ...(title ? { title } : {}),
        ...(body ? { body } : {}),
      },
      android: androidNotification(),
      // FCM does not present notification payloads while the app is active.
      // Explicitly request the iOS foreground banner/list and sound so a
      // foreground push is visible on both platforms, not only in the tray
      // after the app is backgrounded.
      ios: {
        sound: 'default',
        foregroundPresentationOptions: {
          alert: true,
          badge: true,
          banner: true,
          list: true,
          sound: true,
        },
      },
    });
  } catch (error) {
    // Foreground notification presentation must never interrupt the app.
    recordError(error, 'push: display notification failed');
  }
};

/** Long enough for a slow connection, short enough not to hold up signing out. */
const DETACH_TIMEOUT_MS = 5_000;

/**
 * Detaches this device's push token from the signed-in account. Call it on
 * sign-out, before the auth token is cleared.
 *
 * Signing out re-registers the token anonymously, but an anonymous register
 * only records the device; it never takes it off the account it was attached
 * to. Without this the device kept receiving the old account's turn
 * notifications, path names included, after signing out.
 *
 * The server keeps the device (it still gets general broadcasts) and only
 * clears the account. Best-effort: it never throws and gives up after
 * DETACH_TIMEOUT_MS, so a slow or offline network cannot block sign-out.
 */
export const detachPushDevice = async (): Promise<void> => {
  const detach = async (): Promise<void> => {
    // Modular API, which the RN 0.88 upgrade moves this whole file to. Using it
    // here already keeps this working unchanged when the branch merges up.
    const token = await getToken(getMessaging());
    if (!token) {
      return;
    }
    const result = await pushControllerRemove({ path: { token } });
    if (result.error !== undefined) {
      const status = 'response' in result ? result.response?.status ?? 0 : 0;
      if (status === 0) {
        // No answer: offline or the connection dropped. Expected, not a fault.
        logBreadcrumb('push: sign-out detach got no response from the server');
        return;
      }
      throw new Error(`Push device detach failed with HTTP ${status}`);
    }
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      logBreadcrumb('push: sign-out detach timed out');
      resolve();
    }, DETACH_TIMEOUT_MS);
  });

  try {
    await Promise.race([detach(), timeout]);
  } catch (error) {
    recordError(error, 'push: sign-out detach failed');
  } finally {
    clearTimeout(timer);
  }
};

/**
 * What a registration request came to. `no-response` means the request got no
 * HTTP response at all — the device was offline, the connection dropped, or it
 * timed out. That is not a fault; the server answering with an error is, and is
 * thrown instead.
 */
type RegistrationOutcome = 'registered' | 'no-response';

const NO_RESPONSE_BREADCRUMB = 'push: registration got no response from the server';

/**
 * Try `attempt` once more, as soon as the device reports a usable connection.
 *
 * Registration runs as the app opens, which is exactly when a phone is often
 * still between networks. Without this, a missed registration waited for the
 * next launch. NetInfo reports the current state immediately on subscribing, so
 * a device that is already back online retries straight away. One retry only:
 * it cannot loop.
 */
const retryWhenOnline = (attempt: () => Promise<RegistrationOutcome>): (() => void) => {
  let done = false;
  // Declared before subscribing: NetInfo calls the listener synchronously,
  // inside `addEventListener`, whenever it already knows the state (always, as
  // App subscribes at startup). A `const` assigned from the call was not set
  // yet there, so the retry threw instead of running.
  let unsubscribe: (() => void) | undefined;
  unsubscribe = NetInfo.addEventListener((state) => {
    const online = state.isConnected === true && state.isInternetReachable !== false;
    if (done || !online) {
      return;
    }
    done = true;
    unsubscribe?.();
    attempt()
      .then((outcome) => {
        if (outcome === 'no-response') {
          logBreadcrumb(NO_RESPONSE_BREADCRUMB);
        }
      })
      .catch((error) => recordError(error, 'push: registration retry failed'));
  });
  // Already online: the listener ran during the call above, before it could
  // unsubscribe itself.
  if (done) {
    unsubscribe();
  }
  return () => {
    done = true;
    unsubscribe?.();
  };
};

/** Requests permission, registers the current token, and tracks token rotation. */
export const registerPushNotifications = async (authToken?: string | null): Promise<() => void> => {
  try {
    // Android 13+ does not show notifications until the runtime permission is
    // granted. Firebase's iOS-oriented requestPermission API alone does not
    // trigger this Android prompt.
    if (Platform.OS === 'android' && Platform.Version >= 33) {
      const permission = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
      );
      if (permission !== PermissionsAndroid.RESULTS.GRANTED) {
        return () => undefined;
      }
    }

    // Notifee owns local notification presentation on both platforms, and
    // requests the same iOS notification authorization as FCM. Do not also
    // call RNFirebase's deprecated requestPermission API: a second request
    // cannot grant anything extra and only duplicates the system check.
    const notifeePermission = await notifee.requestPermission();
    if (notifeePermission.authorizationStatus === NotifeeAuthorizationStatus.DENIED) {
      return () => undefined;
    }

    // Create the channel while the app is active, before the first possible
    // background delivery. FCM's OS-rendered notification path cannot create
    // a Notifee channel for us when the app process is suspended.
    await ensureAndroidNotificationChannel();

    const register = async (token: string): Promise<RegistrationOutcome> => {
      const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
      const result = await pushControllerRegister({
        // Pass the current SSO token through the generated operation. This is
        // important for the optional-auth device endpoint: an interceptor can
        // run after the SDK has already resolved security, leaving the token
        // registered anonymously and `attachedToUser` false.
        auth: authToken ?? undefined,
        body: {
          token,
          platform: Platform.OS === 'ios' ? 'ios' : 'android',
          ...(typeof timeZone === 'string' && timeZone.length > 0 ? { timeZone } : {}),
        },
      });

      if (result.error !== undefined || result.data === undefined) {
        const status = 'response' in result ? result.response?.status ?? 0 : 0;
        if (status === 0) {
          return 'no-response';
        }
        throw new Error(`Push device registration failed with HTTP ${status}`);
      }
      return 'registered';
    };

    const messaging = getDefaultMessaging();
    let stopRetry: () => void = () => undefined;
    if ((await register(await getToken(messaging))) === 'no-response') {
      logBreadcrumb(NO_RESPONSE_BREADCRUMB);
      stopRetry = retryWhenOnline(async () => register(await getToken(messaging)));
    }
    const unsubscribe = onTokenRefresh(messaging, (token) => {
      register(token)
        .then((outcome) => {
          if (outcome === 'no-response') {
            logBreadcrumb(NO_RESPONSE_BREADCRUMB);
          }
        })
        .catch((error) => recordError(error, 'push: token refresh registration failed'));
    });
    return () => {
      stopRetry();
      unsubscribe();
    };
  } catch (error) {
    recordError(error, 'push: registration failed');
    return () => undefined;
  }
};
