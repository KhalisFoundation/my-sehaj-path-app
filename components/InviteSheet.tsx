import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Modal,
  Pressable,
  ScrollView,
  Share,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { ModalBackdrop } from './ModalBackdrop';
import Clipboard from '@react-native-clipboard/clipboard';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText as Text } from './AppText';
import { InviteSheetStyles as styles } from '@styles';
import { Constants, ErrorConstants, UIConstants } from '@constants';
import { trackSharedPathEvent, trackSharedPathOutcome } from '../utils/sharedPathAnalytics';
import { recordError } from '../utils/crashlytics';
import { useAppSelector } from '../store/hooks';
import { createInvite, enableSharing, listActiveInvites } from '../store/groupApi';
import { inviteLinkFor } from '../navigation/linking';
import { getStoredInvite, storeInviteLink } from '../store/inviteLink';
import type { SehajPathActiveInvite } from '@api/generated/types.gen';
import { formatDateTime, isAfter } from '../utils/dateTime';

const EXPIRY_OPTIONS: Array<{ label: string; hours: number | null }> = [
  { label: Constants.EXPIRY_24_HOURS, hours: 24 },
  { label: Constants.EXPIRY_7_DAYS, hours: 168 },
  { label: Constants.EXPIRY_30_DAYS, hours: 720 },
  { label: Constants.NO_EXPIRY, hours: null },
];

const formatExpiry = (expiresAt: string | null): string => {
  if (expiresAt === null) {
    return Constants.NO_EXPIRY;
  }

  const formatted = formatDateTime(expiresAt);
  return `${Constants.EXPIRES} ${formatted}`;
};

interface Props {
  visible: boolean;
  sehajPathId: string;
  /** Owner's local row, used to carry pre-share reading history on first share. */
  localPathId?: number;
  onClose: () => void;
  /** Called once sharing is on, so the caller can reload its member list. */
  onShared?: () => void;
  /** Called after the server accepts a newly created invite link. */
  onCreated?: () => void;
  onSignIn?: () => void | Promise<void>;
  autoCreate?: boolean;
  initialExpiryHours?: number | null;
}

/**
 * "Invite a member", as a sheet over the path rather than a screen of its own.
 *
 * Inviting is a step inside looking at a path, not a place to navigate to — the
 * reader wants the link and then wants to be back where they were. A sheet also
 * keeps the path visible behind it, which is the context that makes the link
 * mean something.
 *
 * Opening the sheet enables sharing, then reuses the newest encrypted link the
 * server gives to an active admin. A new raw token is minted only when the
 * admin explicitly chooses an expiry and taps "Create new link".
 */
export const InviteSheet = ({
  visible,
  sehajPathId,
  localPathId,
  onClose,
  onShared,
  onCreated,
  onSignIn,
  autoCreate = false,
  initialExpiryHours = 168,
}: Props) => {
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const [modalVisible, setModalVisible] = useState(visible);
  const modalVisibleRef = useRef(visible);
  const sheetTranslateY = useRef(new Animated.Value(visible ? 0 : windowHeight)).current;
  const backdropOpacity = useRef(new Animated.Value(visible ? 1 : 0)).current;
  const isOnline = useAppSelector((state) => state.network.isOnline);
  const isSignedIn = useAppSelector((state) => state.auth.status === 'signedIn');
  const [link, setLink] = useState<string | null>(null);
  const [linkExpiry, setLinkExpiry] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [expiryHours, setExpiryHours] = useState<number | null>(initialExpiryHours);
  const [activeInvites, setActiveInvites] = useState<SehajPathActiveInvite[]>([]);
  const [linkExpired, setLinkExpired] = useState(false);
  const [creating, setCreating] = useState(false);
  const [inviteLoadSucceeded, setInviteLoadSucceeded] = useState(false);
  const [inviteLoadFailed, setInviteLoadFailed] = useState(false);
  const [loadRetryKey, setLoadRetryKey] = useState(0);
  const [createFailed, setCreateFailed] = useState(false);
  // An auto-create request is a distinct transient state. Keep the expiry
  // controls hidden from the first frame of the sheet until the request has
  // either produced a link or failed; otherwise the create form can flash
  // underneath the sheet animation while the active-link request is settling.
  const [autoCreatePending, setAutoCreatePending] = useState(false);
  const [signInBusy, setSignInBusy] = useState(false);
  const [signInError, setSignInError] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  // State updates after a press handler returns. This ref closes that small
  // gap, so two quick taps cannot present two native share sheets at once.
  const sharingRef = useRef(false);
  // Start loading so opening the sheet never briefly shows the create state
  // before the active-link request has returned.
  const [loadingInvite, setLoadingInvite] = useState(true);

  useEffect(() => {
    let animation: Animated.CompositeAnimation;
    if (visible) {
      animation = Animated.parallel([
        Animated.spring(sheetTranslateY, {
          toValue: 0,
          useNativeDriver: true,
          bounciness: 0,
        }),
        Animated.timing(backdropOpacity, {
          toValue: 1,
          duration: 160,
          useNativeDriver: true,
        }),
      ]);
    } else {
      animation = Animated.parallel([
        Animated.timing(sheetTranslateY, {
          toValue: windowHeight,
          duration: 240,
          useNativeDriver: true,
        }),
        Animated.timing(backdropOpacity, {
          toValue: 0,
          duration: 180,
          useNativeDriver: true,
        }),
      ]);
    }

    if (visible) {
      sheetTranslateY.setValue(windowHeight);
      backdropOpacity.setValue(0);
      modalVisibleRef.current = true;
      setModalVisible(true);
      requestAnimationFrame(() => animation.start());
    } else if (modalVisibleRef.current) {
      animation.start(({ finished }) => {
        if (finished) {
          modalVisibleRef.current = false;
          setModalVisible(false);
        }
      });
    }

    return () => animation.stop();
  }, [backdropOpacity, sheetTranslateY, visible, windowHeight]);

  // Reset the visible state before the first frame of a newly opened sheet.
  // A normal effect runs after that frame, which briefly exposed the previous
  // empty/create state while the active-invite request was starting.
  useLayoutEffect(() => {
    if (visible) {
      setLink(null);
      setLinkExpiry(null);
      setActiveInvites([]);
      setLinkExpired(false);
      setInviteLoadSucceeded(false);
      setInviteLoadFailed(false);
      setCreateFailed(false);
      setProblem(null);
      setLoadingInvite(true);
      setAutoCreatePending(autoCreate);
    }
  }, [autoCreate, sehajPathId, visible]);

  useEffect(() => {
    if (!visible) {
      setLink(null);
      setLinkExpiry(null);
      setActiveInvites([]);
      setLinkExpired(false);
      setInviteLoadSucceeded(false);
      setInviteLoadFailed(false);
      setCreateFailed(false);
      setLoadingInvite(true);
      setAutoCreatePending(false);
      return;
    }
    let cancelled = false;

    const loadInvite = async () => {
      setProblem(null);
      setCopied(false);
      setLoadingInvite(true);
      setInviteLoadSucceeded(false);
      setInviteLoadFailed(false);

      try {
        if (!isSignedIn) {
          setProblem(Constants.INVITE_LOGIN_REQUIRED);
          return;
        }
        if (!isOnline) {
          setInviteLoadFailed(true);
          setProblem(Constants.INVITE_GO_ONLINE_TO_SHARE);
          return;
        }
        const shared = await enableSharing(sehajPathId, localPathId);
        if (cancelled) {
          return;
        }
        if (!shared.ok) {
          setProblem(shared.message);
          setInviteLoadFailed(true);
          return;
        }
        onShared?.();

        const [stored, active] = await Promise.all([
          getStoredInvite(sehajPathId),
          listActiveInvites(sehajPathId),
        ]);
        if (!cancelled) {
          // An unsuccessful active-invites response is not the same as an
          // empty response. Treating it as empty made a temporary outage look
          // like a first-time invite and could cause an admin to mint links
          // unnecessarily. Keep the sheet in an explicit error state instead.
          if (!active.ok) {
            setProblem(active.message);
            setLink(null);
            setLinkExpiry(null);
            setActiveInvites([]);
            setLinkExpired(false);
            setInviteLoadSucceeded(false);
            setInviteLoadFailed(true);
            setAutoCreatePending(false);
            return;
          }
          const now = new Date();
          const serverInvites = active.data.filter(
            (invite) => invite.expiresAt === null || isAfter(invite.expiresAt, now)
          );
          const storedIsValid =
            stored !== null && (stored.expiresAt === null || isAfter(stored.expiresAt, now));
          const reusableInvite = serverInvites.find((invite) => invite.token !== null);
          setLinkExpired(stored !== null && !storedIsValid && reusableInvite === undefined);
          // The server is authoritative for revocation. A locally cached URL
          // only knows its expiry time, so displaying it after a successful
          // empty active-invites response would let an admin copy a revoked
          // link. Show Create link instead.
          const nextLink = reusableInvite?.token ? inviteLinkFor(reusableInvite.token) : null;
          setLink(nextLink);
          setLinkExpiry(reusableInvite?.expiresAt ?? null);
          setActiveInvites(serverInvites);
          setInviteLoadSucceeded(true);
          setInviteLoadFailed(false);
          if (nextLink !== null || !autoCreate) {
            setAutoCreatePending(false);
          }
        }
      } finally {
        if (!cancelled) {
          setLoadingInvite(false);
        }
      }
    };

    loadInvite().catch((error: unknown) => {
      if (cancelled) {
        return;
      }
      recordError(error, 'InviteSheet: failed to load active invite links');
      // Do not fall back to the create-link state when loading failed. That
      // state means the server explicitly confirmed that no active link
      // exists; an outage must remain visible as an error with no controls.
      setLoadingInvite(false);
      setLink(null);
      setLinkExpiry(null);
      setActiveInvites([]);
      setLinkExpired(false);
      setInviteLoadSucceeded(false);
      setInviteLoadFailed(true);
      setAutoCreatePending(false);
      setProblem(ErrorConstants.FAILED_TO_LOAD_INVITE_LINK);
    });
    return () => {
      cancelled = true;
    };
    // `onShared` is deliberately not a dependency: it is redefined on every
    // render of the parent, and depending on it would mint a fresh link each
    // time the path behind the sheet re-renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOnline, isSignedIn, loadRetryKey, visible, sehajPathId]);

  useEffect(() => {
    if (visible) {
      trackSharedPathEvent('INVITE_SHEET_OPEN');
    }
  }, [visible]);

  const retryInviteLoad = useCallback(() => {
    setProblem(null);
    setInviteLoadFailed(false);
    setLoadRetryKey((value) => value + 1);
  }, []);

  const createNewLink = useCallback(
    async (source: 'manual' | 'automatic' = 'manual') => {
      if (creating) {
        return;
      }
      if (!isSignedIn) {
        setProblem(Constants.INVITE_LOGIN_REQUIRED);
        return;
      }
      setCreating(true);
      setProblem(null);
      setCreateFailed(false);
      const analyticsEvent = source === 'automatic' ? 'INVITE_AUTO_CREATE' : 'INVITE_CREATE';
      try {
        const invite = await createInvite(sehajPathId, expiryHours);
        if (invite.ok) {
          const nextLink = inviteLinkFor(invite.data.token);
          await storeInviteLink(sehajPathId, nextLink, invite.data.expiresAt);
          setLink(nextLink);
          setLinkExpiry(invite.data.expiresAt);
          setActiveInvites((current) => [
            {
              id: invite.data.id,
              token: invite.data.token,
              expiresAt: invite.data.expiresAt,
              createdAt: invite.data.createdAt,
            },
            ...current,
          ]);
          setCreateFailed(false);
          setAutoCreatePending(false);
          trackSharedPathOutcome(analyticsEvent, 'success');
          // Let the parent update its invite action immediately. The sheet may
          // be closed before a follow-up active-invites request completes.
          onCreated?.();
        } else {
          // Transport and 5xx failures are recorded centrally by groupApi. A
          // handled 4xx here still matters because it blocked an explicit admin
          // action, so record it once at this UI boundary without duplicating the
          // transport/server report.
          if (invite.kind === 'refused' && invite.status < 500) {
            recordError(new Error(invite.message), 'InviteSheet: create invite refused', {
              group_failure_kind: 'refused',
              group_http_status: String(invite.status),
            });
          }
          const message = invite.message || ErrorConstants.FAILED_TO_CREATE_INVITE;
          setProblem(message);
          setCreateFailed(true);
          setAutoCreatePending(false);
        }
      } catch (error) {
        recordError(error, 'InviteSheet: failed to create or store invite link');
        setProblem(ErrorConstants.FAILED_TO_CREATE_INVITE);
        setCreateFailed(true);
        setAutoCreatePending(false);
      } finally {
        setCreating(false);
      }
    },
    [creating, expiryHours, isSignedIn, onCreated, sehajPathId]
  );

  const retryCreate = useCallback(() => {
    setProblem(null);
    createNewLink().catch(() => undefined);
  }, [createNewLink]);

  const handleSignIn = useCallback(async () => {
    if (!onSignIn || signInBusy) {
      return;
    }
    setSignInBusy(true);
    setSignInError(null);
    try {
      await onSignIn();
    } catch (error: unknown) {
      recordError(error, 'InviteSheet: sign in failed');
      setSignInError('Could not start login. Please try again.');
    } finally {
      setSignInBusy(false);
    }
  }, [onSignIn, signInBusy]);

  useEffect(() => {
    if (
      visible &&
      inviteLoadSucceeded &&
      !loadingInvite &&
      // `autoCreatePending`, not the `autoCreate` prop: the prop stays true for
      // as long as the sheet is open, so a failed create would run this effect
      // again the moment `creating` went back to false, and keep going for as
      // long as the server kept refusing. The pending flag is cleared on
      // failure, and `createFailed` stops a retry until the person asks.
      autoCreatePending &&
      !createFailed &&
      link === null &&
      !creating
    ) {
      createNewLink('automatic').catch(() => undefined);
    }
  }, [
    autoCreatePending,
    createFailed,
    createNewLink,
    creating,
    inviteLoadSucceeded,
    link,
    loadingInvite,
    visible,
  ]);

  const copy = useCallback(() => {
    if (!link) {
      return;
    }
    Clipboard.setString(link);
    trackSharedPathOutcome('INVITE_COPY', 'success');
    // Confirmed in place rather than with a toast: the reader is looking at the
    // button they just pressed, and a copy with no acknowledgement gets pressed
    // again and again.
    setCopied(true);
  }, [link]);

  const share = useCallback(async () => {
    if (!link || sharingRef.current) {
      return;
    }
    sharingRef.current = true;
    setSharing(true);
    try {
      await Share.share({ message: link });
      trackSharedPathOutcome('INVITE_SHARE', 'success');
    } catch {
      // Dismissing the sheet rejects on some platforms. Nothing went wrong.
      trackSharedPathOutcome('INVITE_SHARE', 'cancelled');
    } finally {
      sharingRef.current = false;
      setSharing(false);
    }
  }, [link]);

  // The server keeps a one-way hash of invite tokens. A link can therefore be
  // copied only when this device saved the raw token at creation time. When
  // there are several server-side links, showing their identical-looking dates
  // is not actionable; the newest one is enough to explain the state.
  const newestActiveInvite = activeInvites[0] ?? null;
  const signInRequired = !isSignedIn;
  const autoCreating =
    (autoCreate || autoCreatePending) && inviteLoadSucceeded && link === null && !createFailed;
  let displayedProblem = problem;
  if (!isOnline) {
    displayedProblem = Constants.INVITE_GO_ONLINE_TO_SHARE;
  } else if (problem === 'Login to read together.' && isSignedIn) {
    displayedProblem = ErrorConstants.FAILED_TO_LOAD_INVITE_LINK;
  }

  return (
    <Modal visible={modalVisible} transparent animationType="none" onRequestClose={onClose}>
      <View style={styles.modalRoot}>
        <Animated.View
          pointerEvents="none"
          style={[styles.backdropFill, { opacity: backdropOpacity }]}
        >
          <ModalBackdrop />
        </Animated.View>
        {/* Tapping the dimmed area closes, which is what a sheet is expected to do. */}
        <Pressable style={styles.inviteBackdrop} onPress={onClose} accessibilityLabel="Close" />
        <Animated.View
          style={[styles.inviteSheet, { transform: [{ translateY: sheetTranslateY }] }]}
        >
          <View style={styles.grabberHitArea}>
            <View style={styles.grabber} />
          </View>
          <ScrollView
            style={styles.scroll}
            contentContainerStyle={[styles.content, { paddingBottom: 34 + insets.bottom }]}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            <Text style={styles.title}>{Constants.INVITE_MEMBER_TITLE}</Text>
            <Text style={styles.inviteDescription}>{Constants.INVITE_LINK_DIRECT_JOIN_HINT}</Text>

            {signInRequired ? (
              <View style={styles.loadingState}>
                <Text style={styles.sectionLabel}>{Constants.INVITE_LOGIN_TITLE}</Text>
                <Text style={styles.hint}>{Constants.INVITE_LOGIN_REQUIRED}</Text>
                {signInError ? <Text style={styles.problem}>{signInError}</Text> : null}
                {onSignIn ? (
                  <TouchableOpacity
                    style={[styles.share, signInBusy && styles.disabled]}
                    onPress={() => {
                      handleSignIn().catch(() => undefined);
                    }}
                    disabled={signInBusy}
                    accessibilityRole="button"
                    accessibilityLabel={Constants.LOGIN}
                  >
                    {signInBusy ? (
                      <View style={styles.busyLabel}>
                        <ActivityIndicator color="white" />
                        <Text style={styles.shareText}>{Constants.LOGGING_IN}</Text>
                      </View>
                    ) : (
                      <Text style={styles.shareText}>{Constants.LOGIN}</Text>
                    )}
                  </TouchableOpacity>
                ) : null}
              </View>
            ) : displayedProblem !== null ? (
              <View style={styles.loadingState}>
                <Text style={styles.problem}>{displayedProblem}</Text>
                {inviteLoadFailed && (
                  <TouchableOpacity
                    style={styles.retry}
                    onPress={retryInviteLoad}
                    accessibilityRole="button"
                    accessibilityLabel={Constants.RETRY}
                  >
                    <Text style={styles.shareText}>{Constants.RETRY}</Text>
                  </TouchableOpacity>
                )}
                {createFailed && (
                  <TouchableOpacity
                    style={styles.retry}
                    onPress={retryCreate}
                    accessibilityRole="button"
                    accessibilityLabel={Constants.RETRY}
                  >
                    <Text style={styles.shareText}>{Constants.RETRY}</Text>
                  </TouchableOpacity>
                )}
              </View>
            ) : loadingInvite || autoCreatePending || autoCreating || creating ? (
              <View style={styles.loadingState}>
                <ActivityIndicator color={UIConstants.PRIMARY_COLOR} />
                <Text style={styles.loadingText}>
                  {autoCreating || creating ? Constants.CREATING : Constants.LOADING_INVITE_LINK}
                </Text>
              </View>
            ) : link === null ? (
              <>
                {linkExpired && <Text style={styles.hint}>{Constants.INVITE_LINK_EXPIRED}</Text>}
                {newestActiveInvite !== null ? (
                  <View style={styles.activeInvites}>
                    <Text style={styles.sectionLabel}>{Constants.EXISTING_ACTIVE_LINK}</Text>
                    <Text style={styles.expiryText}>
                      {formatExpiry(newestActiveInvite.expiresAt)}
                    </Text>
                    <Text style={styles.hint}>{Constants.ACTIVE_INVITE_LINK_UNAVAILABLE}</Text>
                  </View>
                ) : null}
                <Text style={styles.sectionLabel}>
                  {newestActiveInvite === null ? Constants.CREATE_A_LINK : Constants.LINK_EXPIRY}
                </Text>
                <View style={styles.expiryOptions}>
                  {EXPIRY_OPTIONS.map((option) => (
                    <TouchableOpacity
                      key={option.label}
                      style={[
                        styles.expiryOption,
                        expiryHours === option.hours && styles.expirySelected,
                      ]}
                      onPress={() => setExpiryHours(option.hours)}
                      accessibilityRole="button"
                    >
                      <Text
                        style={[
                          styles.expiryOptionText,
                          expiryHours === option.hours && styles.expirySelectedText,
                        ]}
                      >
                        {option.label}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
                <Text style={styles.createLinkMessage}>{Constants.CREATE_LINK_HINT}</Text>
                <TouchableOpacity
                  style={styles.share}
                  onPress={() => createNewLink()}
                  accessibilityRole="button"
                >
                  <Text style={styles.shareText}>{Constants.CREATE_LINK}</Text>
                </TouchableOpacity>
              </>
            ) : (
              <>
                <View style={styles.linkRow}>
                  <Text style={styles.link} numberOfLines={1}>
                    {link}
                  </Text>
                  <TouchableOpacity
                    style={styles.copy}
                    onPress={copy}
                    accessibilityRole="button"
                    accessibilityLabel={Constants.COPY_LINK}
                  >
                    <Text style={styles.copyText}>
                      {copied ? Constants.COPIED : Constants.COPY_LINK}
                    </Text>
                  </TouchableOpacity>
                </View>

                <Text style={styles.expiryText}>{formatExpiry(linkExpiry)}</Text>

                <TouchableOpacity
                  style={[styles.share, sharing && styles.disabled]}
                  onPress={share}
                  disabled={sharing}
                  accessibilityRole="button"
                  accessibilityLabel={Constants.SHARING_OPTIONS}
                  accessibilityState={{ disabled: sharing }}
                >
                  {sharing ? (
                    <View style={styles.busyLabel}>
                      <ActivityIndicator color={UIConstants.PRIMARY_COLOR} />
                      <Text style={styles.shareText}>Sharing…</Text>
                    </View>
                  ) : (
                    <Text style={styles.shareText}>{Constants.SHARING_OPTIONS}</Text>
                  )}
                </TouchableOpacity>
              </>
            )}
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
};
