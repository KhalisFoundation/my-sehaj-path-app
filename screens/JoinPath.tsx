import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, TouchableOpacity, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { AppText as Text } from '../components/AppText';
import { JoinPathStyles as styles } from '@styles';
import { Constants, ErrorConstants, Routes } from '@constants';
import {
  joinInvite,
  reportUnexpectedGroupRefusal,
  resolveInvite,
  resolveInvitePreview,
} from '../store/groupApi';
import { startLogin } from '@auth';
import { useAppSelector } from '../store/hooks';
import { trackSharedPathOutcome } from '../utils/sharedPathAnalytics';
import { recordError } from '../utils/crashlytics';
import { showErrorAlert } from '../utils/Error';
import type { RootStackParamList } from '../App';
import { useScreenAnalytics } from '@hooks';
import { ensureAccessiblePath } from '../store/applyServerResponse';
import { store } from '../store';
import { runConfirmedAccountSync } from '../store/confirmedSync';

type Props = NativeStackScreenProps<RootStackParamList, 'JoinPath'>;

type Stage =
  | { name: 'loading' }
  | { name: 'switching-account' }
  | { name: 'ready'; pathId: string; pathName: string; memberCount: number }
  | { name: 'joining'; pathId: string; pathName: string; memberCount: number }
  | { name: 'member'; pathId: string; pathName: string }
  | { name: 'signed-out'; pathId?: string; pathName?: string; memberCount?: number }
  | { name: 'sync-error'; message: string }
  | { name: 'dead'; message: string };

/** Shows the invite details before a reader confirms their direct join. */
export const JoinPath = ({ route, navigation }: Props) => {
  const { token } = route.params;
  useScreenAnalytics('JoinPath', 'JoinPath');
  const [stage, setStage] = useState<Stage>({ name: 'loading' });
  const authStatus = useAppSelector((state) => state.auth.status);
  const signingIn = useAppSelector((state) => state.auth.signingIn);
  const authEmail = useAppSelector((state) => state.auth.email);
  // Watched so the invite loads again once an account switch has finished.
  const syncAccount = useAppSelector((state) => state.sync.account);

  const goHome = useCallback(() => {
    navigation.reset({ index: 0, routes: [{ name: Routes.Home }] });
  }, [navigation]);

  /**
   * A joined path is owned by another account, so it is allocated locally by
   * the authenticated accessible-path refresh. Resolve that local id before
   * opening Continue; otherwise the invite screen would join successfully but
   * have no path id with which to render the progress tab.
   */
  const openJoinedPath = useCallback(
    async (sehajPathId: string): Promise<boolean> => {
      try {
        const localPathId = await ensureAccessiblePath(store, sehajPathId);
        if (localPathId === null) {
          showErrorAlert(ErrorConstants.FAILED_TO_OPEN_SHARED_PATH);
          return false;
        }
        // Keep the canonical group id on the route as well as in Redux. The
        // latter is normally written by `ensureAccessiblePath`, but Continue
        // must be able to fetch members/current-session on its very first
        // focused render even if persistence or a Redux update is still
        // settling after the join.
        navigation.replace(Routes.Continue, {
          pathId: localPathId,
          sehajPathId,
          initialTab: 'progress',
        });
        return true;
      } catch (error) {
        recordError(error, 'JoinPath: failed to open joined path');
        showErrorAlert(ErrorConstants.FAILED_TO_OPEN_SHARED_PATH);
        return false;
      }
    },
    [navigation]
  );

  const load = useCallback(async () => {
    if (authStatus === 'unknown' || signingIn) {
      return;
    }
    setStage({ name: 'loading' });

    // Invite joining must not race the account association performed after SSO.
    // Finish any fresh-account association or A → B switch before resolving
    // the invite, otherwise B's group response could be written into A's local
    // dataset. This is deliberately silent: the invite already established the
    // account context, and local progress is never merged into the group.
    // A device still holding ANOTHER account's data (A → B) is the app-wide
    // switch flow's to handle: it switches by itself when A is backed up,
    // asks only when A has unsent work, and keeps A's copy on the device.
    // Syncing here instead failed with a generic error when A had unsent
    // work, and otherwise cleared A's data without keeping that copy. Wait for
    // the switch; this runs again once the account changes.
    if (
      authStatus === 'signedIn' &&
      authEmail &&
      syncAccount !== null &&
      syncAccount !== authEmail
    ) {
      // Not the plain spinner: the switch may not happen now (the reader
      // chose "Continue offline", or a restore needs recovering first), and a
      // spinner with no button left them stuck. There is no header back
      // button, and an invite opened cold has nothing behind it.
      setStage({ name: 'switching-account' });
      return;
    }
    if (authStatus === 'signedIn' && authEmail && syncAccount !== authEmail) {
      const synced = await runConfirmedAccountSync(store, authEmail);
      if (!synced) {
        setStage({
          name: 'sync-error',
          message: ErrorConstants.FAILED_TO_SYNC,
        });
        return;
      }
    }

    const preview =
      authStatus === 'signedIn' ? await resolveInvite(token) : await resolveInvitePreview(token);
    if (!preview.ok) {
      setStage(
        preview.kind === 'signed-out'
          ? { name: 'signed-out' }
          : { name: 'dead', message: preview.message }
      );
      return;
    }

    // A public preview can show the path before sign-in, but joining itself
    // cannot. Do not first offer Join Now only to replace it with Sign in after
    // the tap — the receiver should have one clear flow: Sign in → Join Now.
    if (authStatus !== 'signedIn') {
      setStage({
        name: 'signed-out',
        pathId: preview.data.sehajPathId,
        pathName: preview.data.name,
        memberCount: preview.data.memberCount,
      });
      return;
    }

    if (preview.data.membership === 'ACTIVE') {
      setStage({ name: 'member', pathId: preview.data.sehajPathId, pathName: preview.data.name });
      return;
    }

    setStage({
      name: 'ready',
      pathId: preview.data.sehajPathId,
      pathName: preview.data.name,
      memberCount: preview.data.memberCount,
    });
  }, [authEmail, authStatus, signingIn, syncAccount, token]);

  useEffect(() => {
    load().catch(() => undefined);
  }, [load]);

  const join = useCallback(async () => {
    if (stage.name !== 'ready') {
      return;
    }
    if (authStatus !== 'signedIn') {
      setStage({
        name: 'signed-out',
        pathId: stage.pathId,
        pathName: stage.pathName,
        memberCount: stage.memberCount,
      });
      return;
    }

    setStage({
      name: 'joining',
      pathId: stage.pathId,
      pathName: stage.pathName,
      memberCount: stage.memberCount,
    });
    const result = await joinInvite(token);
    if (result.ok) {
      setStage({ name: 'member', pathId: stage.pathId, pathName: stage.pathName });
      const opened = await openJoinedPath(stage.pathId);
      if (opened) {
        trackSharedPathOutcome('JOIN', 'success');
      }
      return;
    }
    reportUnexpectedGroupRefusal('join invite', result, [404, 410]);
    if (result.kind === 'signed-out') {
      setStage({
        name: 'signed-out',
        pathId: stage.pathId,
        pathName: stage.pathName,
        memberCount: stage.memberCount,
      });
    } else {
      showErrorAlert(result.message);
      setStage({ name: 'dead', message: result.message });
    }
  }, [authStatus, openJoinedPath, stage, token]);

  const signIn = useCallback(async () => {
    try {
      await startLogin();
      // Auth state changes after the SSO callback. The `load` effect above is
      // keyed to that state, so it will refresh this invite with authenticated
      // membership and show Join Now exactly once.
    } catch (error) {
      recordError(error, 'JoinPath: login failed');
      showErrorAlert(ErrorConstants.FAILED_TO_OPEN_SHARED_PATH);
    }
  }, []);

  if (stage.name === 'loading') {
    return (
      <View style={styles.centered}>
        <ActivityIndicator />
        <Text style={styles.body}>Opening this Sehaj Path…</Text>
      </View>
    );
  }

  if (stage.name === 'switching-account') {
    return (
      <View style={styles.centered}>
        <ActivityIndicator />
        <Text style={styles.body}>{Constants.INVITE_WAITING_FOR_ACCOUNT_SWITCH}</Text>
        <TouchableOpacity style={styles.secondary} onPress={goHome} accessibilityRole="button">
          <Text style={styles.secondaryText}>{Constants.NOT_NOW}</Text>
        </TouchableOpacity>
      </View>
    );
  }

  if (stage.name === 'signed-out') {
    const inviteDetails =
      stage.pathName === undefined
        ? null
        : Constants.INVITE_MEMBER_COUNT.replace('{count}', String(stage.memberCount ?? 0));
    return (
      <View style={styles.centered}>
        <Text style={styles.eyebrow}>{Constants.INVITE_ACCEPT_EYEBROW}</Text>
        {stage.pathName !== undefined && <Text style={styles.title}>{stage.pathName}</Text>}
        {inviteDetails !== null && <Text style={styles.body}>{inviteDetails}</Text>}
        <Text style={styles.title}>Login to join</Text>
        <Text style={styles.body}>
          Reading together needs an account, so the group knows who is reading. Your invite stays
          valid.
        </Text>
        <TouchableOpacity style={styles.primary} onPress={signIn} accessibilityRole="button">
          <Text style={styles.primaryText}>Login</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.secondary} onPress={goHome} accessibilityRole="button">
          <Text style={styles.secondaryText}>Not now</Text>
        </TouchableOpacity>
      </View>
    );
  }

  if (stage.name === 'member') {
    return (
      <View style={styles.centered}>
        <Text style={styles.eyebrow}>You’re reading together</Text>
        <Text style={styles.title}>{stage.pathName}</Text>
        <Text style={styles.body}>{Constants.ALREADY_PATH_MEMBER}</Text>
        <TouchableOpacity
          style={styles.primary}
          onPress={() => openJoinedPath(stage.pathId).catch(() => undefined)}
          accessibilityRole="button"
        >
          <Text style={styles.primaryText}>{Constants.OPEN_PATH}</Text>
        </TouchableOpacity>
        {/*
          An invite opened from outside the app starts the stack at this screen,
          so there is nothing behind it to go back to. Every stage needs a way
          out, including this one, which is also what stays on screen if opening
          the path fails after a successful join.
        */}
        <TouchableOpacity style={styles.secondary} onPress={goHome} accessibilityRole="button">
          <Text style={styles.secondaryText}>Not now</Text>
        </TouchableOpacity>
      </View>
    );
  }

  if (stage.name === 'sync-error') {
    return (
      <View style={styles.centered}>
        <Text style={styles.title}>Unable to sync your progress</Text>
        <Text style={styles.body}>{stage.message}</Text>
        <TouchableOpacity
          style={styles.primary}
          onPress={() => load().catch(() => undefined)}
          accessibilityRole="button"
        >
          <Text style={styles.primaryText}>Retry</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.secondary} onPress={goHome} accessibilityRole="button">
          <Text style={styles.secondaryText}>Not now</Text>
        </TouchableOpacity>
      </View>
    );
  }

  if (stage.name === 'ready' || stage.name === 'joining') {
    const busy = stage.name === 'joining';
    const memberText = Constants.INVITE_MEMBER_COUNT.replace('{count}', String(stage.memberCount));
    return (
      <View style={styles.centered}>
        <Text style={styles.eyebrow}>{Constants.INVITE_ACCEPT_EYEBROW}</Text>
        <Text style={styles.title}>{stage.pathName}</Text>
        <Text style={styles.body}>{memberText}</Text>
        <TouchableOpacity
          style={[styles.primary, busy && styles.disabled]}
          onPress={join}
          disabled={busy}
          accessibilityRole="button"
          accessibilityState={{ disabled: busy }}
        >
          <Text style={styles.primaryText}>{busy ? 'Joining…' : Constants.JOIN_NOW}</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.secondary} onPress={goHome} accessibilityRole="button">
          <Text style={styles.secondaryText}>Not now</Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <View style={styles.centered}>
      <Text style={styles.title}>This link can’t be opened</Text>
      <Text style={styles.body}>{stage.message}</Text>
      <TouchableOpacity style={styles.secondary} onPress={goHome} accessibilityRole="button">
        <Text style={styles.secondaryText}>Go to my paths</Text>
      </TouchableOpacity>
    </View>
  );
};
