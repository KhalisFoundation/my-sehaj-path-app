import React, { useCallback, useEffect, useRef, useState, useMemo } from 'react';
import {
  ActivityIndicator,
  Alert,
  RefreshControl,
  View,
  ScrollView,
  Pressable,
  Image,
  type ScrollViewInstance,
} from 'react-native';
import { AppText as Text } from '../components/AppText';
import { pathPercentage as calculatePathPercentage } from '../utils/pathPercentage';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useNavigationState } from '@react-navigation/native';
import {
  BackButton,
  NavContent,
  SecondaryButton,
  SimpleText,
  SecondaryHeading,
  ImportantText,
  PathRename,
  PathOptionsMenu,
  Calender,
  MembersRow,
  InviteSheet,
  TurnsTab,
  LoginRequiredDialog,
} from '@components';
import {
  Constants,
  EDGES_ALL_SIDES,
  ErrorConstants,
  Routes,
  PATH_DATA,
  UIConstants,
} from '@constants';
import { ContinueScreenStyles, SafeAreaStyle } from '@styles';
import { PathData, useScreenAnalytics } from '@hooks';
import { startLogin } from '@auth';
import {
  displayReadingAng,
  recordError,
  showErrorAlert,
  trackEvent,
  trackSharedPathOutcome,
  subscribePushTap,
  isTurnNotificationType,
} from '@utils';
import { removePathAndSyncState, store } from '../store';
import { ensureAccessiblePath } from '../store/applyServerResponse';
import { useAppDispatch, useAppSelector } from '../store/hooks';
import { selectVisiblePaths } from '../store/selectors';
import { canInvite, isPersonalPath, isTurnStillLive } from '../store/groupPaths';
import { takeRecurringTurn } from '../store/takeTurn';
import { isRecurringTurn } from '../store/recurringTurn';
import {
  listMembers,
  listActiveInvites,
  avatarUrlFor,
  avatarHeaders,
  currentSession,
  cancelSlot,
  loadPlan,
  startReading,
  takeoverReading,
  leavePath,
  deleteSharedPath,
  makeMemberAdmin,
  setMemberAdmin,
  removeMember,
  reportUnexpectedGroupRefusal,
} from '../store/groupApi';
import { turnAt, UPCOMING_TURN_LOOKAHEAD_DAYS } from '../store/slotAvailability';
import type { SehajPathMember, SehajPathSlot } from '@api/generated/types.gen';
import { ContinueIcon } from '@icons';
import { initialOf } from '../components/MemberAvatars';
import { getAngContent } from '../db';
import { RootStackParamList } from '../App';
import { ContinueScreenBackground } from '../assets/Images';
import { BackgroundImage } from '../components/BackgroundImage';
import { onForeground } from '../store/syncLifecycle';
import { setPathShared } from '../store/slices/syncSlice';
import { notifyPlanRefresh, subscribePlanRefresh } from '../store/planEvents';
import { persistence } from '../store/instance';
import { getStoredInviteState } from '../store/inviteLink';
import { connectLive, type LiveHandle, type LivePosition } from '../store/liveSession';
import {
  addLocalDays,
  asLocalDateTime as dayjs,
  differenceInMinutes,
  formatUpcomingTurnDay,
  formatTurnTimeRange,
  isAfter,
  parseLegacyPathDate,
} from '../utils/dateTime';
import { continueBackTarget, isOwnLiveReader } from '../utils/continueBack';

type ContinueProps = NativeStackScreenProps<RootStackParamList, 'Continue'>;

const formatLiveReaderTime = (reader: {
  startedAt: string;
  slotEndsAt: string | null | undefined;
}): string =>
  [
    dayjs(reader.startedAt).format('h:mm A'),
    reader.slotEndsAt ? dayjs(reader.slotEndsAt).format('h:mm A') : 'Now',
  ].join(' - ');

export const Continue = ({ route, navigation }: ContinueProps) => {
  const {
    pathId,
    initialTab,
    notificationTapAt,
    turnStartsAt,
    sehajPathId: routeSehajPathId,
    knownOtherMember = false,
    returnToReader,
  } = route.params;

  /**
   * Group data is loaded only when a path can be represented on the server.
   * Turns is available only after another active member has joined. Members
   * remains available for personal paths so the owner can create/share one.
   */
  const syncMeta = useAppSelector((state) => state.sync.meta);
  const dispatch = useAppDispatch();
  const isOnline = useAppSelector((state) => state.network.isOnline);
  const isSignedIn = useAppSelector((state) => state.auth.status === 'signedIn');
  const authDisplayName = useAppSelector((state) => {
    const name = [state.auth.firstname, state.auth.lastname]
      .filter((part): part is string => Boolean(part?.trim()))
      .join(' ')
      .trim();
    return name || state.auth.email || Constants.YOU;
  });
  const groupMeta = syncMeta[pathId];
  const groupMetaShared = groupMeta?.shared;
  const groupMetaGroupId = groupMeta?.groupId;

  /**
   * Two different questions, and conflating them made the invite button
   * unreachable: a path becomes shared BY being invited into.
   *
   * `invitableId` — the server knows this path, so it can be shared. This is
   * what the members row and the `+` need. Both are the SERVER's id for the
   * path (`groupId`), never the id this device syncs under — the group
   * endpoints answer the latter with a 404.
   * `sehajPathId` — it IS shared, so there are turns to schedule and a live
   * reading to join.
   */
  // Joining from an invite already gives us the canonical group id. Prefer
  // persisted metadata once it exists, but do not wait for it before loading
  // this path's current members, turn plan and reader session on first focus.
  // A route group id is useful before metadata has been restored (for example
  // after accepting an invite), but it must not overrule persisted knowledge
  // that this local path is personal. Personal paths can have a group id only
  // because they are shareable, before a second member joins.
  const hasExplicitGroupRoute =
    typeof routeSehajPathId === 'string' &&
    routeSehajPathId.length > 0 &&
    groupMetaShared !== false;
  const invitableId = canInvite(groupMeta) ? groupMeta.groupId : routeSehajPathId ?? null;
  // Metadata is intentionally removed with a stale path card. Retain the
  // route's group id so Continue can still ask the server why a just-opened
  // card vanished instead of falling back to a generic load failure.
  const lastKnownGroupIdRef = useRef<string | null>(routeSehajPathId ?? null);
  if (invitableId !== null) {
    lastKnownGroupIdRef.current = invitableId;
  }

  const [members, setMembers] = useState<SehajPathMember[]>([]);
  // Whether this screen's own members load has answered. Until it has, Home's
  // already-loaded hint (`knownOtherMember`) stands in for it.
  const [membersLoaded, setMembersLoaded] = useState(false);
  const [membersError, setMembersError] = useState<string | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteAutoCreate, setInviteAutoCreate] = useState(false);
  const [inviteStatus, setInviteStatus] = useState<'unknown' | 'none' | 'active' | 'expired'>(
    'unknown'
  );
  const [inviteExpiryHours, setInviteExpiryHours] = useState<number | null>(168);
  const [signInPrompt, setSignInPrompt] = useState<{
    title: string;
    message: string;
  } | null>(null);
  const [signInBusy, setSignInBusy] = useState(false);
  const [signInError, setSignInError] = useState<string | null>(null);
  // Several focus/sync effects can refresh members at the same time. Keep
  // only the newest response; an older 404 must not replace a newer local
  // member list with the generic error state.
  const membersLoadVersionRef = useRef(0);
  const inviteStatusLoadVersionRef = useRef(0);
  const loginPromptTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unavailablePathHandledRef = useRef(false);
  // The path these focus effects last loaded. Coming back from reading (or any
  // other screen) refocuses Continue; asking /members again then only repeated
  // what the first open already fetched.
  const membersFocusLoadedForRef = useRef<string | null>(null);
  // The path whose first focus has passed. Later focuses (coming back from the
  // reader) refresh the path, so another member's change shows.
  const pathFocusSeenForRef = useRef<string | null>(null);
  const currentTabRef = useRef<string>('progress');

  const activeMembers = useMemo(
    () => members.filter((member) => member.status === 'ACTIVE'),
    [members]
  );

  const membersForDisplay = useMemo(() => {
    if (members.length > 0) {
      return members;
    }
    return [
      {
        id: `local-member-${pathId}`,
        userId: null,
        isMine: true,
        role: 'ADMIN' as const,
        status: 'ACTIVE' as const,
        displayLabel: authDisplayName,
        joinedAt: null,
      },
    ];
  }, [authDisplayName, members, pathId]);
  // A path's start date is its server path date. Reading days belong to the
  // streak calculation only: using the first shared reading day here made a
  // path created two days ago become "started 1 day ago" after refresh.
  const sharedStartDate = groupMeta?.startDate;
  const hasOtherMember = activeMembers.some((member) => !member.isMine);
  // Keep the shared UI available immediately from the persisted sync flag.
  // Membership is refreshed in the background, so waiting for that request
  // made Continue briefly look like a personal path on every launch.
  // Home's hint counts only until this screen's own members load answers.
  const cachedMemberCount = useAppSelector(
    (state) => state.memberMetadata.byPathId[pathId]?.memberCount
  );
  const otherMemberHint = !membersLoaded && (knownOtherMember || (cachedMemberCount ?? 0) > 1);
  const isSharedPath =
    hasOtherMember || groupMetaShared === true || hasExplicitGroupRoute || otherMemberHint;
  // Turns is a group-only feature. Cached metadata can briefly say `shared`
  // after a member has left, so it never decides Turns. A Home open uses Home's
  // already-loaded members until this screen's own load answers, so a shared
  // path shows Turns at once and a personal path never shows it. Invite joins
  // and notification routes carry an explicit group id and are already known
  // to be group paths, so they can render immediately.
  const showTurnsTab = hasOtherMember || hasExplicitGroupRoute || otherMemberHint;

  // A link makes a path shareable, not shared. Its owner is the first active
  // membership, so group turns and live-reading rules begin only once another
  // active member exists.
  const sehajPathId = isSharedPath ? invitableId : null;

  useEffect(() => {
    if (sehajPathId === null || isOnline) {
      return;
    }
    Alert.alert(
      Constants.SHARED_PATH_OFFLINE_TITLE,
      Constants.SHARED_PATH_OFFLINE_MESSAGE,
      [{ text: Constants.OK, onPress: () => navigation.goBack() }],
      { cancelable: false }
    );
  }, [isOnline, navigation, sehajPathId]);

  const isSharedPathAdmin = activeMembers.some(
    (member) => member.isMine && member.role === 'ADMIN'
  );
  const isLastActiveAdmin =
    isSharedPathAdmin && !activeMembers.some((member) => !member.isMine && member.role === 'ADMIN');
  const hasOnlyCurrentMember = isPersonalPath(activeMembers);
  // Personal paths are owned by the local user. Shared paths are governed by
  // the server membership role, so regular members must not receive owner
  // controls such as rename or delete.
  const canManagePath = sehajPathId === null || hasOnlyCurrentMember || isSharedPathAdmin;
  // `/invites/active` intentionally reveals recoverable invite tokens, so the
  // server limits it to admins. Do not probe it for a regular member while the
  // Members tab is loading; that was the source of the repeated expected 403s.
  // Do not infer invite permission from an owner relationship, a cached
  // `shared` flag, or an empty member list. `active` returns reusable tokens,
  // so only a membership response that explicitly says ADMIN may call it.
  const canManageInvites = isSharedPathAdmin;

  const loadMembers = useCallback(async () => {
    const requestVersion = ++membersLoadVersionRef.current;
    if (!invitableId) {
      // The path has not reached the server yet, so there is no membership
      // endpoint to ask. Invite-ready personal paths do have a group id and
      // are deliberately probed below: another member may have just joined on
      // another device, while this device still has cached `shared: false`.
      setMembers([]);
      setMembersLoaded(true);
      setMembersError(null);
      return;
    }
    const result = await listMembers(invitableId);
    if (requestVersion !== membersLoadVersionRef.current) {
      return;
    }
    // Every membership, not only the active ones: a pending request is not a
    // member, but it IS the thing an admin has to act on, and the only place
    // that is visible is here.
    if (!result.ok) {
      // The Home cache can still contain a shared path for a moment after its
      // admin deleted it. The API keeps the legacy 404 status but supplies an
      // exact reason code, so this screen can remove the stale copy without
      // confusing deletion with a member being removed.
      if (
        result.kind === 'refused' &&
        result.status === 410 &&
        result.code === 'PATH_DELETED' &&
        groupMetaShared === true
      ) {
        setMembers([]);
        setMembersError(null);
        if (!unavailablePathHandledRef.current) {
          unavailablePathHandledRef.current = true;
          dispatch(removePathAndSyncState({ pathId }));
          navigation.popTo(Routes.Home, { pathDeleted: true });
        }
        return;
      }
      if (
        result.kind === 'refused' &&
        result.status === 404 &&
        result.code === 'PATH_MEMBERSHIP_ENDED' &&
        groupMetaShared === true
      ) {
        setMembers([]);
        setMembersError(null);
        if (!unavailablePathHandledRef.current) {
          unavailablePathHandledRef.current = true;
          dispatch(removePathAndSyncState({ pathId }));
          navigation.popTo(Routes.Home, { pathMembershipEnded: true });
        }
        return;
      }
      // During the first render the sync metadata may not yet have learned
      // that this is a personal path. Treat that expected 404 exactly like
      // the explicit `shared === false` branch above. Real shared paths keep
      // the error and retry UI, including deleted/inaccessible paths.
      if (result.kind === 'refused' && result.status === 404 && groupMetaShared !== true) {
        setMembers([]);
        setMembersLoaded(true);
        setMembersError(null);
        return;
      }
      setMembers([]);
      setMembersError(result.message || ErrorConstants.FAILED_TO_LOAD_MEMBERS);
      return;
    }

    const nextMembers = result.data;
    // Do not schedule a global LayoutAnimation here. Opening the invite sheet
    // refreshes members while React Native is mounting a separate Modal
    // surface. On iOS Fabric, that race can try to animate an already removed
    // component and abort the app ("query unregistered component"). The tab
    // updates immediately instead, which is safe for both the modal and the
    // native share sheet.
    setMembers(nextMembers);
    setMembersLoaded(true);
    setMembersError(null);
    // The active member list is the immediate source of truth. Updating the
    // durable mode here means Continue's personal fallback and PathScreen's
    // save strategy agree even before the next full foreground refresh.
    const shared = nextMembers.some((member) => member.status === 'ACTIVE' && !member.isMine);
    if (groupMetaShared !== shared || groupMetaGroupId !== invitableId) {
      dispatch(
        setPathShared({
          pathId,
          groupId: invitableId,
          shared,
        })
      );
    }
    // Ensure the path start date and shared-mode flag are both durable before
    // a rapid app close/reopen. This is intentionally a flush of the existing
    // persistence coordinator, not a second cache or storage key.
    await persistence.flush();
  }, [dispatch, groupMetaGroupId, groupMetaShared, invitableId, navigation, pathId]);

  const loadInviteStatus = useCallback(async () => {
    const requestVersion = ++inviteStatusLoadVersionRef.current;
    if (invitableId && !canManageInvites && !membersLoaded && membersError === null) {
      // Whether this reader is an admin is not known until /members answers.
      // Saying 'none' now showed "Create link" for a moment before an existing
      // link replaced it. Keep loading; this runs again once members load.
      setInviteStatus('unknown');
      return;
    }
    if (!invitableId || !canManageInvites) {
      setInviteStatus('none');
      return;
    }
    // Keep whatever is showing while this re-checks. Opening the Members tab
    // runs it again, and swapping Create link for a spinner on every tap
    // flickered. The first load is already 'unknown', so it still spins.
    const active = await listActiveInvites(invitableId);
    // A link can be created while an older status request is still in flight.
    // Never let that stale response hide the newly-created active link.
    if (requestVersion !== inviteStatusLoadVersionRef.current) {
      return;
    }
    if (active.ok) {
      const now = new Date();
      const hasActiveInvite = active.data.some(
        (invite) => invite.expiresAt === null || isAfter(invite.expiresAt, now)
      );
      setInviteStatus(hasActiveInvite ? 'active' : 'none');
      return;
    }

    // A new personal path is not a group yet, so the admin-only active-invite
    // endpoint legitimately answers 404 until sharing is enabled. That is a
    // normal "no link exists" state, not a loading/error state; leave the
    // Members tab showing the Create invite link controls.
    if (active.kind === 'refused' && active.status === 404) {
      setInviteStatus('none');
      return;
    }

    // A failed background status request is not proof that the invite state
    // changed. In particular, a newly-created path can briefly have a usable
    // group id while its first invite-status request is still settling. Do
    // not replace an already-visible Create/Share action with a spinner the
    // user did not ask for. Opening that action still performs the
    // authoritative server check in InviteSheet.
    const storedState = await getStoredInviteState(invitableId);
    if (requestVersion === inviteStatusLoadVersionRef.current) {
      setInviteStatus((current) => (storedState === 'none' ? current : storedState));
    }
  }, [canManageInvites, invitableId, membersError, membersLoaded]);

  // The latest invite check, for the focus effect below. Depending on it
  // directly re-ran that effect (and /members) whenever the admin flag or the
  // members-loaded state changed.
  const loadInviteStatusRef = useRef(loadInviteStatus);
  loadInviteStatusRef.current = loadInviteStatus;

  // Invite status follows membership: it is checked again once /members says
  // whether this reader is an admin, without asking for /members again.
  useEffect(() => {
    loadInviteStatus().catch(() => {
      // Keep a concrete state visible when a background refresh fails.
    });
  }, [loadInviteStatus]);

  /**
   * Re-read on focus, not only on mount.
   *
   * Returning from the approval screen is the case that matters: the admin has
   * just changed exactly this list, and a stale copy would keep offering a
   * decision they have already made.
   *
   * This also runs on mount, so it is the only place /members is loaded on
   * open; a separate mount effect asked for it a second time.
   *
   * On a later focus it only re-reads while the Members tab is showing (the
   * approval case above). Every tab switch already re-reads /members, so
   * coming back from reading on another tab does not need to.
   */
  useFocusEffect(
    useCallback(() => {
      const key = invitableId ?? '';
      if (membersFocusLoadedForRef.current === key && currentTabRef.current !== 'members') {
        return;
      }
      membersFocusLoadedForRef.current = key;
      loadMembers().catch(() => undefined);
      loadInviteStatusRef.current().catch(() => {
        // Keep a concrete state visible when a background refresh fails.
      });
    }, [invitableId, loadMembers])
  );

  useScreenAnalytics('Continue', 'Continue');
  const [pathState, setPathState] = useState({
    pathData: {
      pathId: 0,
      saveData: { angNumber: 0, verseId: 0 },
      progress: 0,
      startDate: '',
      completionDate: '',
      pathName: '',
    },
    pathAng: 0,
    pathPercentage: 0,
    daysAgo: 0,
    averageAngs: 0,
    finishDate: '',
    showData: false,
    pathName: '',
  });

  const [uiState, setUiState] = useState({
    showPathRename: false,
    tabs: initialTab || 'progress',
    streakValue: null as number | null,
  });
  currentTabRef.current = uiState.tabs;
  // A notification can navigate to an already-mounted Continue route with a
  // new `initialTab`. Apply that request once per changed route param; using a
  // plain effect on `uiState.tabs` would otherwise force users back to the
  // original tab every time they switched tabs themselves.
  const lastRequestedInitialTabRef = useRef({ initialTab, notificationTapAt });
  useEffect(() => {
    const previousRequest = lastRequestedInitialTabRef.current;
    if (
      !initialTab ||
      (previousRequest.initialTab === initialTab &&
        previousRequest.notificationTapAt === notificationTapAt)
    ) {
      return;
    }
    lastRequestedInitialTabRef.current = { initialTab, notificationTapAt };
    setUiState((previous) => ({ ...previous, tabs: initialTab }));
  }, [initialTab, notificationTapAt]);
  useEffect(() => {
    if (!showTurnsTab && uiState.tabs === 'turns') {
      setUiState((previous) => ({ ...previous, tabs: 'progress' }));
    }
  }, [showTurnsTab, uiState.tabs]);
  const showMemberSummary =
    (uiState.tabs === 'progress' || uiState.tabs === 'streak') &&
    isSignedIn &&
    sehajPathId !== null &&
    activeMembers.length > 0;
  const showTurnsContent =
    isSignedIn && showTurnsTab && uiState.tabs === 'turns' && sehajPathId !== null && isSharedPath;

  // A newly-created personal path has no server group until its first
  // foreground sync. Opening Members is the explicit request to share it, so
  // provision that group before showing the share-link action.
  useEffect(() => {
    if (isSignedIn && uiState.tabs === 'members' && sehajPathId === null && invitableId === null) {
      onForeground(null).catch(() => undefined);
    }
  }, [invitableId, isSignedIn, sehajPathId, uiState.tabs]);

  const handleSharePath = useCallback(async () => {
    if (!isSignedIn) {
      setSignInPrompt({
        title: Constants.INVITE_LOGIN_TITLE,
        message: Constants.INVITE_LOGIN_REQUIRED,
      });
      return;
    }
    if (invitableId !== null) {
      setInviteAutoCreate(false);
      setInviteOpen(true);
      return;
    }

    // A personal path needs its server counterpart before an invite can be
    // minted. `onForeground` owns the outbox ordering; read the resulting
    // metadata directly so this tap either opens the invite sheet or explains
    // why it could not.
    try {
      await onForeground(null);
    } catch (error) {
      recordError(error, 'Continue: failed to sync before sharing');
      showErrorAlert(ErrorConstants.FAILED_TO_SHARE_PATH);
      return;
    }
    const refreshedMeta = store.getState().sync.meta[pathId];
    if (canInvite(refreshedMeta)) {
      setInviteAutoCreate(false);
      setInviteOpen(true);
      return;
    }
    Alert.alert(
      'Unable to share this path',
      'Please check your connection, let the path sync, and try again.'
    );
  }, [invitableId, isSignedIn, pathId]);

  const handleCreateInvite = useCallback(
    async (autoCreate = true) => {
      if (!isSignedIn) {
        setSignInPrompt({
          title: Constants.INVITE_LOGIN_TITLE,
          message: Constants.INVITE_LOGIN_REQUIRED,
        });
        return;
      }
      if (invitableId === null) {
        try {
          await onForeground(null);
        } catch (error) {
          recordError(error, 'Continue: failed to sync before creating invite');
          showErrorAlert(ErrorConstants.FAILED_TO_SHARE_PATH);
          return;
        }
        const refreshedMeta = store.getState().sync.meta[pathId];
        if (!canInvite(refreshedMeta)) {
          Alert.alert(
            'Unable to share this path',
            'Please check your connection, let the path sync, and try again.'
          );
          return;
        }
      }
      setInviteAutoCreate(autoCreate);
      setInviteOpen(true);
    },
    [invitableId, isSignedIn, pathId]
  );

  const streak = useRef<number>(0);
  /** Set while a delete is in flight, so the path vanishing is not an error. */
  const isDeletingRef = useRef<boolean>(false);
  const matchedPath = useAppSelector((state) =>
    selectVisiblePaths(state).find((path: PathData) => path.pathId === pathId)
  );
  const hasLocalPath = matchedPath !== undefined;
  // Read by the focus refresh without re-running it when the fetched path lands.
  const hasLocalPathRef = useRef(hasLocalPath);
  hasLocalPathRef.current = hasLocalPath;
  // The name is already present in the Redux path record. Reading it directly
  // avoids briefly rendering the previous value while the derived pathState
  // catches up after a refresh from another device.
  const displayedPathName =
    matchedPath?.pathName || pathState.pathName || pathState.pathData?.pathName || '';
  const previousRoute = useNavigationState((state) => state.routes[state.index - 1]?.name);
  const isFromPath = previousRoute === Routes.Path;
  // This device's own live reading of this path, still open under Continue
  // (the reader opened Progress/Streaks from its menu).
  const drivingReaderUnderneath = useNavigationState((state) =>
    isOwnLiveReader(state.routes[state.index - 1], pathId)
  );

  const handleStreakUpdate = useCallback((newStreakValue: number | null) => {
    setUiState((prev) => ({ ...prev, streakValue: newStreakValue }));
  }, []);

  const calculatePathCompletion = useCallback((path: PathData, serverStartDate?: number) => {
    const today = dayjs().startOf('day');
    // A member can open a shared path before the local path record has been
    // refreshed with the server-owned start date. Use sync metadata as the
    // authoritative fallback so the projected completion date is still shown.
    let startDate = dayjs('invalid');
    // Shared paths have one group start date. A member's local record may
    // have been created on the day they joined, so prefer the server value
    // whenever it is available instead of showing a misleading 0-day age.
    if (serverStartDate) {
      startDate = dayjs(serverStartDate).startOf('day');
    } else if (path.startDate) {
      startDate = parseLegacyPathDate(path.startDate).startOf('day');
    }
    if (!startDate.isValid()) {
      return {
        finishDate: '',
        daysAgo: 0,
        averageAngs: path.saveData.angNumber || 0,
      };
    }
    const days = Math.max(0, today.diff(startDate, 'day'));
    const averageMatchedAngs = (path.saveData.angNumber || 0) / (days ? days : 1);

    const remainingAngs = PATH_DATA.LAST_ANG_NUMBER - path.saveData.angNumber;
    const remainingDays = remainingAngs / (averageMatchedAngs ? averageMatchedAngs : 1);
    const completionDate = today.add(remainingDays, 'day');

    return {
      finishDate: dayjs(completionDate).format('D-MMMM-YYYY'),
      daysAgo: today.format('D-MMMM-YYYY') === startDate.format('D-MMMM-YYYY') ? 0 : days,
      averageAngs: averageMatchedAngs === Infinity ? 0 : parseFloat(averageMatchedAngs.toFixed(2)),
    };
  }, []);

  const updateTheData = useCallback(() => {
    if (!matchedPath) {
      // A path the user just deleted is SUPPOSED to disappear. Reporting that as
      // a failed load told them the delete had gone wrong when it had worked.
      if (isDeletingRef.current) {
        return;
      }
      // The companion effect below resolves this stale group route to either
      // "path deleted" or "no longer a member" using its canonical id.
      if (lastKnownGroupIdRef.current !== null) {
        return;
      }
      showErrorAlert(ErrorConstants.FAILED_TO_LOAD_PATH_DATA, () => navigation.goBack(), 'Retry');
      return;
    }
    const storedPathAng = matchedPath.saveData.angNumber || 0;
    const pathAng = displayReadingAng(storedPathAng);
    const pathPercentage = calculatePathPercentage(storedPathAng);
    const { finishDate, daysAgo, averageAngs } = calculatePathCompletion(
      matchedPath,
      sharedStartDate
    );

    setPathState((previous) => {
      if (
        previous.pathAng === pathAng &&
        previous.pathPercentage === pathPercentage &&
        previous.daysAgo === daysAgo &&
        previous.averageAngs === averageAngs &&
        previous.finishDate === finishDate &&
        previous.pathName === matchedPath.pathName &&
        previous.showData === pathAng >= 10
      ) {
        return previous;
      }
      return {
        pathData: matchedPath,
        pathAng,
        pathPercentage,
        daysAgo,
        averageAngs,
        finishDate,
        showData: pathAng >= 10,
        pathName: matchedPath.pathName,
      };
    });
  }, [calculatePathCompletion, matchedPath, navigation, sharedStartDate]);

  // Render the persisted cache immediately. Opening a path is a read-only
  // navigation and must not start a foreground account sync (which briefly
  // shows the global “Syncing your progress…” notice). Use the pull-to-refresh
  // gesture below when the user explicitly wants fresh server data.
  useFocusEffect(updateTheData);

  /**
   * Fetch this path's group record on focus. The first open skips it when the
   * path is already in the store, because Home's focus pull or the app's
   * foreground sync has just fetched the same list. A path not on the device
   * yet (a notification or link) is fetched straight away, and every later
   * focus (coming back from the reader) fetches it again so a change another
   * member made meanwhile shows without pull-to-refresh. This deliberately avoids
   * `onForeground`: it is not an account-wide sync and must not show the
   * global “Loading your progress” notice.
   *
   * `loadMembers` remains responsible for translating deletion/removal error
   * codes into the correct user message. An inaccessible row simply returns
   * null here, leaving that exact-code check intact.
   */
  useFocusEffect(
    useCallback(() => {
      const groupId = invitableId ?? routeSehajPathId;
      if (!groupId) {
        return undefined;
      }
      const firstFocus = pathFocusSeenForRef.current !== groupId;
      pathFocusSeenForRef.current = groupId;
      if (firstFocus && hasLocalPathRef.current) {
        return undefined;
      }
      let cancelled = false;
      // Pass the route's local id as well as the group id. Older/link-only
      // metadata can lack `groupId`; without this identity a response that
      // began before deletion could allocate the path again after it vanished.
      ensureAccessiblePath(store, groupId, pathId)
        .then(() => {
          // The Redux update re-runs `updateTheData` above with the fresh
          // record. Nothing needs to be manually scrolled or re-centred.
          if (cancelled) {
            return;
          }
        })
        .catch((error: unknown) => {
          if (!cancelled) {
            recordError(error, 'Continue: path-scoped refresh failed');
          }
        });
      return () => {
        cancelled = true;
      };
    }, [invitableId, pathId, routeSehajPathId])
  );

  useEffect(() => {
    if (matchedPath || isDeletingRef.current || lastKnownGroupIdRef.current === null) {
      return;
    }
    let cancelled = false;
    const groupId = lastKnownGroupIdRef.current;
    listMembers(groupId)
      .then((result) => {
        if (cancelled || result.ok || result.kind !== 'refused') {
          return;
        }
        if (result.code === 'PATH_DELETED') {
          navigation.popTo(Routes.Home, { pathDeleted: true });
        } else if (result.code === 'PATH_MEMBERSHIP_ENDED') {
          navigation.popTo(Routes.Home, { pathMembershipEnded: true });
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [matchedPath, navigation]);

  // Member metadata arrives after the local path row. Recalculate once it is
  // available so elapsed days and the projected average match every account.
  useEffect(() => {
    if (activeMembers.length > 0) {
      updateTheData();
    }
  }, [activeMembers.length, updateTheData]);

  // The reader content is bundled with the app, so Continue must work fully
  // offline. Network state only affects cloud sync, never opening a path.
  const [joining, setJoining] = useState(false);
  const [readAlongAvailable, setReadAlongAvailable] = useState(false);
  const [ownLiveSession, setOwnLiveSession] = useState<{
    sessionId: string;
    startAng: number;
    startedAt: string;
    slotEndsAt: string | null | undefined;
  } | null>(null);
  const [liveReader, setLiveReader] = useState<{
    sessionId: string;
    member: SehajPathMember | null;
    label: string;
    startedAt: string;
    slotEndsAt: string | null | undefined;
    startAng: number;
    currentAng: number;
  } | null>(null);
  const [upcomingTurn, setUpcomingTurn] = useState<SehajPathSlot | null>(null);
  const [activeOwnTurn, setActiveOwnTurn] = useState<SehajPathSlot | null>(null);
  const [scheduleSlots, setScheduleSlots] = useState<SehajPathSlot[]>([]);
  const [upcomingTurnsLoading, setUpcomingTurnsLoading] = useState(false);
  const upcomingTurnsRequestRef = useRef(0);
  const [refreshing, setRefreshing] = useState(false);
  const [previewLines, setPreviewLines] = useState<string[]>([]);
  /** The live socket is the source of truth for the preview's current position. */
  const [livePreviewPosition, setLivePreviewPosition] = useState<LivePosition | null>(null);
  const previewLiveRef = useRef<LiveHandle | null>(null);
  const previewScrollRef = useRef<ScrollViewInstance | null>(null);
  const hasActiveSharedSession = sehajPathId !== null && liveReader !== null;
  const showUpcomingTurns = sehajPathId !== null && isSharedPath && uiState.tabs === 'progress';

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      const refreshLiveReader = async () => {
        if (!sehajPathId) {
          setReadAlongAvailable(false);
          setLiveReader(null);
          setOwnLiveSession(null);
          return;
        }
        const result = await currentSession(sehajPathId);
        // A transient request failure must not erase a reader that was already
        // shown. The focus effect retries on its interval; only a successful
        // response proving that there is no live session may clear the card.
        if (!result.ok) {
          return;
        }
        if (!result.data || !isTurnStillLive(result.data)) {
          if (!cancelled) {
            setReadAlongAvailable(false);
            setLiveReader(null);
            setOwnLiveSession(null);
          }
          return;
        }
        const session = result.data;
        let loaded = members;
        if (loaded.length === 0) {
          const fetched = await listMembers(sehajPathId);
          loaded = fetched.ok ? fetched.data : [];
        }
        const mine = loaded.find((member) => member.isMine);
        if (!cancelled) {
          const isAnotherReader = mine === undefined || session.readerMemberId !== mine.id;
          setReadAlongAvailable(isAnotherReader);
          const readerMember = session.readerMemberId
            ? loaded.find((member) => member.id === session.readerMemberId) ?? null
            : null;
          if (isAnotherReader) {
            setOwnLiveSession(null);
            setLiveReader({
              sessionId: session.id,
              member: readerMember,
              label: session.readerLabel,
              startedAt: session.startedAt,
              slotEndsAt: session.slotEndsAt,
              // Keep the server's stored value here. Ang 0 is displayed as
              // Ang 1 in UI, but `startAng` is a protocol value used by
              // finish to prove which session this is.
              startAng: session.startAng,
              currentAng: displayReadingAng(session.currentAng),
            });
          } else {
            setLiveReader(null);
            setOwnLiveSession({
              sessionId: session.id,
              startAng: session.startAng,
              startedAt: session.startedAt,
              slotEndsAt: session.slotEndsAt,
            });
          }
        }
      };
      refreshLiveReader().catch(() => undefined);
      const interval = setInterval(() => {
        refreshLiveReader().catch(() => undefined);
      }, 10000);
      return () => {
        cancelled = true;
        clearInterval(interval);
      };
    }, [members, sehajPathId])
  );

  /**
   * Continue's live card is a view of the reader's socket, not a second poll.
   * The REST current-session response tells us who is reading so the card can
   * appear quickly; this connection supplies the authoritative Ang and pixel
   * offset and keeps the preview moving while the reader scrolls.
   */
  useEffect(() => {
    const sessionId = liveReader?.sessionId;
    if (!sehajPathId || !sessionId || uiState.tabs !== 'progress') {
      setLivePreviewPosition(null);
      previewLiveRef.current?.close();
      previewLiveRef.current = null;
      return;
    }

    let cancelled = false;
    setLivePreviewPosition(null);
    previewLiveRef.current?.close();
    previewLiveRef.current = null;

    connectLive({
      sehajPathId,
      onJoined: (snapshot) => {
        if (cancelled) {
          return;
        }
        // A session can end and be replaced while this socket is opening. Do
        // not let an older joined snapshot move the new preview backwards.
        if (!snapshot || snapshot.sessionId !== sessionId) {
          setLivePreviewPosition(null);
          if (!snapshot) {
            setLiveReader((reader) => (reader?.sessionId === sessionId ? null : reader));
            setReadAlongAvailable(false);
          }
          return;
        }
        setLivePreviewPosition(snapshot);
        setLiveReader((reader) => {
          if (!reader || reader.sessionId !== snapshot.sessionId) {
            return reader;
          }
          return {
            ...reader,
            currentAng: displayReadingAng(snapshot.currentAng),
            label: snapshot.readerLabel ?? reader.label,
          };
        });
      },
      onPosition: (position) => {
        if (cancelled) {
          return;
        }
        // The transport joins a path room, so a delayed packet from an older
        // session can still arrive after a takeover. Sequence numbers order
        // packets within a session; this check rejects packets across sessions.
        const packetSessionId = (position as LivePosition & { sessionId?: unknown }).sessionId;
        if (typeof packetSessionId === 'string' && packetSessionId !== sessionId) {
          return;
        }
        setLivePreviewPosition(position);
        setLiveReader((reader) =>
          reader && reader.sessionId === sessionId
            ? displayReadingAng(position.currentAng) === reader.currentAng
              ? reader
              : { ...reader, currentAng: displayReadingAng(position.currentAng) }
            : reader
        );
      },
      onReadingEnded: (ended) => {
        if (!cancelled && ended.sessionId === sessionId) {
          setLivePreviewPosition(null);
          setLiveReader(null);
          setReadAlongAvailable(false);
        }
      },
      onPathDeleted: () => {
        if (!cancelled) {
          dispatch(removePathAndSyncState({ pathId }));
          navigation.popTo(Routes.Home, { pathDeleted: true });
        }
      },
      onMembershipEnded: () => {
        if (!cancelled) {
          dispatch(removePathAndSyncState({ pathId }));
          navigation.popTo(Routes.Home, { pathMembershipEnded: true });
        }
      },
      onEnded: () => {
        // Keep the REST-backed card during a transient network drop. The
        // existing focus poll will remove it only when the server confirms the
        // session has actually ended.
      },
    })
      .then((handle) => {
        if (cancelled) {
          handle.close();
          return;
        }
        previewLiveRef.current = handle;
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      previewLiveRef.current?.close();
      previewLiveRef.current = null;
    };
  }, [dispatch, liveReader?.sessionId, navigation, pathId, sehajPathId, uiState.tabs]);

  const loadUpcomingTurn = useCallback(async () => {
    const requestVersion = ++upcomingTurnsRequestRef.current;
    if (sehajPathId === null || !isSharedPath) {
      setUpcomingTurn(null);
      setActiveOwnTurn(null);
      setScheduleSlots([]);
      setUpcomingTurnsLoading(false);
      return;
    }
    setUpcomingTurnsLoading(true);
    const now = new Date();
    const from = now;
    const to = addLocalDays(now, UPCOMING_TURN_LOOKAHEAD_DAYS);
    const result = await loadPlan(sehajPathId, from, to);
    if (requestVersion !== upcomingTurnsRequestRef.current) {
      return;
    }
    if (!result.ok) {
      setUpcomingTurn(null);
      setActiveOwnTurn(null);
      setScheduleSlots([]);
      setUpcomingTurnsLoading(false);
      return;
    }
    setScheduleSlots(result.data.slots);
    const next = result.data.slots
      .filter((slot) => slot.status === 'SCHEDULED' && isAfter(slot.startsAt, now))
      .sort((left, right) => left.startsAt.localeCompare(right.startsAt))[0];
    setUpcomingTurn(next ?? null);
    setUpcomingTurnsLoading(false);
  }, [isSharedPath, sehajPathId]);

  // The calendar, slot editor, and turn notifications publish this event after
  // a server-side schedule change. The Progress tab derives its upcoming card
  // from a separate query, so it must subscribe too instead of waiting for the
  // user to pull to refresh or navigate away and back.
  useEffect(() => {
    if (sehajPathId === null || !isSharedPath) {
      return;
    }
    return subscribePlanRefresh((changedPathId) => {
      if (changedPathId !== sehajPathId) {
        return;
      }
      loadUpcomingTurn().catch((error: unknown) => {
        recordError(error, 'Continue: plan event upcoming-turn refresh failed');
      });
    }, sehajPathId);
  }, [isSharedPath, loadUpcomingTurn, sehajPathId]);

  /**
   * Refresh all server-backed data owned by Continue. Notification taps can
   * return to an already-mounted screen, so a pull must refresh the turn plan
   * as well as the surrounding path/member metadata. TurnsTab listens to the
   * same plan event and reloads its calendar data without leaving this screen.
   */
  const handleRefresh = useCallback(async () => {
    if (refreshing) {
      return;
    }
    setRefreshing(true);
    try {
      await Promise.all([
        onForeground(null),
        loadMembers(),
        loadInviteStatus(),
        loadUpcomingTurn(),
      ]);
      if (sehajPathId !== null) {
        notifyPlanRefresh(sehajPathId);
      }
      updateTheData();
    } catch (error) {
      recordError(error, 'Continue: pull-to-refresh failed');
    } finally {
      setRefreshing(false);
    }
  }, [loadInviteStatus, loadMembers, loadUpcomingTurn, refreshing, sehajPathId, updateTheData]);

  // A notification can bring the user back to an already-mounted Continue
  // screen. Refresh the tapped path immediately instead of waiting for a
  // second navigation or a manual pull-to-refresh. Events for other paths are
  // left queued by the bridge until their Continue screen is opened.
  useFocusEffect(
    useCallback(
      () =>
        subscribePushTap((event) => {
          const matchesPath =
            event.pathId === undefined ||
            event.pathId === String(pathId) ||
            (sehajPathId !== null && event.pathId === sehajPathId);
          if (!matchesPath) {
            return false;
          }
          if (!isTurnNotificationType(event.type)) {
            return false;
          }
          setUiState((previous) =>
            previous.tabs === 'turns' ? previous : { ...previous, tabs: 'turns' }
          );
          handleRefresh().catch((error) => {
            recordError(error, 'Continue: notification tap refresh failed');
          });
          return true;
        }),
      [handleRefresh, pathId, sehajPathId]
    )
  );

  useFocusEffect(
    useCallback(() => {
      loadUpcomingTurn().catch(() => {
        setUpcomingTurn(null);
        setActiveOwnTurn(null);
        setScheduleSlots([]);
        setUpcomingTurnsLoading(false);
      });
    }, [loadUpcomingTurn])
  );

  // A screen can remain open across a slot boundary. Re-evaluate the already
  // loaded plan locally so the action changes from Read along to Take your
  // turn at the exact start time without polling the API every second.
  useEffect(() => {
    const updateActiveOwnTurn = () => {
      const active = turnAt(scheduleSlots);
      setActiveOwnTurn(active?.isMine ? active : null);
    };
    updateActiveOwnTurn();
    const timer = setInterval(updateActiveOwnTurn, 1000);
    return () => clearInterval(timer);
  }, [scheduleSlots]);

  const liveReaderTime = liveReader === null ? '' : formatLiveReaderTime(liveReader);
  // A live session's checkpoint is the authoritative group position. The
  // local path value is only the fallback when nobody is currently reading.
  const previewAng = displayReadingAng(
    livePreviewPosition?.currentAng ?? liveReader?.currentAng ?? pathState.pathAng
  );
  const previewLiveSessionId = liveReader?.sessionId ?? null;
  const previewScrollPosition = Math.max(0, livePreviewPosition?.scrollPosition ?? 0);
  const upcomingTurnMember = upcomingTurn?.readerMemberId
    ? activeMembers.find((member) => member.id === upcomingTurn.readerMemberId)
    : undefined;
  let continueButtonText = Constants.CONTINUE;
  if (joining) {
    continueButtonText = Constants.OPENING_READER;
  } else if (activeOwnTurn !== null) {
    continueButtonText = Constants.TAKE_YOUR_TURN;
  } else if (readAlongAvailable) {
    continueButtonText = Constants.READ_ALONG;
  }

  useEffect(() => {
    if (uiState.tabs !== 'progress' || previewLiveSessionId === null || previewAng <= 0) {
      setPreviewLines([]);
      return;
    }
    let cancelled = false;
    // Do not show the previous Ang while the new Ang is being loaded. Keeping
    // it mounted makes the preview appear to jump backwards during a live move.
    setPreviewLines([]);
    getAngContent(previewAng).then((result) => {
      if (!cancelled && result.success && result.data) {
        // Keep the complete Ang in the clipped preview. The nested scroll view
        // is positioned from the live socket offset below, so the visible top
        // is the same area the reader is currently viewing instead of always
        // being the first four panktee.
        setPreviewLines(result.data.page.map((verse) => verse.verse.unicode));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [previewLiveSessionId, previewAng, uiState.tabs]);

  // ScrollView content is laid out asynchronously. Re-apply the socket offset
  // after the Ang has rendered and whenever a newer position packet arrives.
  useEffect(() => {
    if (!hasActiveSharedSession || previewLines.length === 0) {
      return;
    }
    const timer = setTimeout(() => {
      previewScrollRef.current?.scrollTo({ y: previewScrollPosition, animated: false });
    }, 0);
    return () => clearTimeout(timer);
  }, [hasActiveSharedSession, previewLines.length, previewScrollPosition, previewAng]);

  /** Show Turns, optionally placing the booking sheet above it. */
  const openTurns = useCallback(
    (canBook: boolean) => {
      setUiState((previous) => ({ ...previous, tabs: 'turns' }));
      if (canBook && sehajPathId !== null) {
        navigation.navigate(Routes.ChooseSlot, { sehajPathId, pathId });
      }
    },
    [navigation, pathId, sehajPathId]
  );

  /**
   * Open the reading.
   *
   * A personal path goes straight in, as it always has. A shared one has to
   * settle a question first: is somebody already reading? Whoever opens the
   * screen must arrive knowing which role they hold, because a follower that
   * briefly believes it is driving reports a position and moves the whole
   * group.
   */
  const handleContinue = useCallback(async () => {
    // Go back to the reading that is already open underneath. Pushing a second
    // reader opened a second live connection while the first one still said
    // the reader was away, so followers kept "Reader has left" for good.
    // Going back refocuses it, which tells them the reader is back.
    if (drivingReaderUnderneath) {
      trackEvent('Reading', 'click', 'back to own live reading');
      navigation.goBack();
      return;
    }
    if (!sehajPathId) {
      trackEvent('Reading', 'click', 'start personal reading');
      navigation.push('Path', { pathId });
      return;
    }
    if (joining) {
      return;
    }
    setJoining(true);

    if (!readAlongAvailable && ownLiveSession !== null) {
      setJoining(false);
      navigation.push('Path', {
        pathId,
        live: {
          sehajPathId,
          driving: true,
          sessionId: ownLiveSession.sessionId,
          startAng: ownLiveSession.startAng,
          startedAt: ownLiveSession.startedAt,
          slotEndsAt: ownLiveSession.slotEndsAt,
        },
      });
      return;
    }

    if (readAlongAvailable) {
      // A booked member explicitly requesting Continue gets the server-side
      // hand-off. Members without an active slot receive a quick refusal and
      // continue as followers through the existing path below.
      const takeover = await takeoverReading(sehajPathId);
      if (takeover.ok) {
        trackSharedPathOutcome('TAKEOVER', 'success');
        setJoining(false);
        navigation.push('Path', {
          pathId,
          live: {
            sehajPathId,
            driving: true,
            sessionId: takeover.data.id,
            startAng: takeover.data.startAng,
            startedAt: takeover.data.startedAt,
            slotEndsAt: takeover.data.slotEndsAt,
          },
        });
        return;
      }
      reportUnexpectedGroupRefusal('takeover reading', takeover, [404, 409]);
      // The live card may have become stale while the takeover request was in
      // flight. Re-read only on this failure path: if the old reader finished,
      // the caller should start a normal (possibly unscheduled) session rather
      // than entering a follower view of a session that no longer exists.
      const latest = await currentSession(sehajPathId);
      if (latest.ok && latest.data && isTurnStillLive(latest.data)) {
        trackSharedPathOutcome('READ_ALONG', 'success');
        setJoining(false);
        navigation.push('Path', {
          pathId,
          live: {
            sehajPathId,
            driving: false,
            sessionId: latest.data.id,
            startAng: latest.data.startAng,
            startedAt: latest.data.startedAt,
            slotEndsAt: latest.data.slotEndsAt,
          },
        });
        return;
      }
      const started = await startReading(sehajPathId);
      setJoining(false);
      if (started.ok) {
        trackSharedPathOutcome('READING_START', 'success');
        navigation.push('Path', {
          pathId,
          live: {
            sehajPathId,
            driving: true,
            sessionId: started.data.id,
            startAng: started.data.startAng,
            startedAt: started.data.startedAt,
            slotEndsAt: started.data.slotEndsAt,
          },
        });
        return;
      }
      reportUnexpectedGroupRefusal('start reading', started, [409]);
      Alert.alert(Constants.READER_START_ERROR_TITLE, started.message);
      setReadAlongAvailable(false);
      return;
    }

    // Continue is a live-reading action, not a calendar permission check.
    // First resolve an existing session so this device enters as a follower;
    // otherwise ask the server to start a normal session. The server leaves
    // slotId null when no booked slot belongs to this member.
    const current = await currentSession(sehajPathId);
    reportUnexpectedGroupRefusal('current reading session', current, [404, 409]);

    const turn = current.ok ? current.data : null;

    if (turn !== null && isTurnStillLive(turn)) {
      setJoining(false);
      // The turn may already be THIS device's — a reader who backed out and
      // came back still holds it, and the server keeps it live through a grace
      // period. Resuming as the reader rather than following is the difference
      // between carrying on and being shown "Following <your own name>" over a
      // page you are supposed to be driving.
      // Resolved FRESH, not from state.
      //
      // `members` loads asynchronously, so a reader who pressed Continue before
      // it arrived matched nothing and was handed `driving: false` — made a
      // follower of their own turn. Both devices then believed they were
      // watching, nobody was driving, and the one that tried to share its
      // layout was refused for not holding the turn.
      //
      // The list is already cached by the request above in the common case;
      // paying for it here is worth not deciding the reader's role on a race.
      let loaded = members;
      if (loaded.length === 0) {
        const fetched = await listMembers(sehajPathId);
        loaded = fetched.ok ? fetched.data : [];
      }
      const mine = loaded.find((member) => member.isMine);
      const driving = mine !== undefined && turn.readerMemberId === mine.id;
      if (!driving) {
        const takeover = await takeoverReading(sehajPathId);
        if (takeover.ok) {
          trackSharedPathOutcome('TAKEOVER', 'success');
          setJoining(false);
          navigation.push('Path', {
            pathId,
            live: {
              sehajPathId,
              driving: true,
              sessionId: takeover.data.id,
              startAng: takeover.data.startAng,
              startedAt: takeover.data.startedAt,
              slotEndsAt: takeover.data.slotEndsAt,
            },
          });
          return;
        }
        reportUnexpectedGroupRefusal('takeover reading', takeover, [404, 409]);
      }
      // A live session is already the authoritative destination. If it is
      // another member's session, enter as a follower; do not send the user
      // back to Turns and make them press Read Along again. If it is this
      // member's session, enter as the reader and resume it.
      setJoining(false);
      trackSharedPathOutcome(driving ? 'READING_RESUME' : 'READ_ALONG', 'success');
      navigation.push('Path', {
        pathId,
        live: {
          sehajPathId,
          driving,
          sessionId: turn.id,
          startAng: turn.startAng,
          startedAt: turn.startedAt,
          slotEndsAt: turn.slotEndsAt,
        },
      });
      return;
    }

    const started = await startReading(sehajPathId);
    setJoining(false);

    if (started.ok) {
      trackSharedPathOutcome('READING_START', 'success');
      navigation.push('Path', {
        pathId,
        live: {
          sehajPathId,
          driving: true,
          sessionId: started.data.id,
          startAng: started.data.startAng,
          startedAt: started.data.startedAt,
          slotEndsAt: started.data.slotEndsAt,
        },
      });
      return;
    }
    reportUnexpectedGroupRefusal('start reading', started, [409]);

    // A live session may have appeared between the current-session request and
    // start. Re-read it once and enter as a follower instead of treating the
    // normal race as a booking failure.
    const latest = await currentSession(sehajPathId);
    if (latest.ok && latest.data && isTurnStillLive(latest.data)) {
      setJoining(false);
      navigation.push('Path', {
        pathId,
        live: {
          sehajPathId,
          driving: false,
          sessionId: latest.data.id,
          startAng: latest.data.startAng,
          startedAt: latest.data.startedAt,
          slotEndsAt: latest.data.slotEndsAt,
        },
      });
      return;
    }

    Alert.alert(Constants.READER_START_ERROR_TITLE, started.message);
  }, [
    drivingReaderUnderneath,
    navigation,
    pathId,
    sehajPathId,
    joining,
    members,
    readAlongAvailable,
    ownLiveSession,
  ]);

  const handleLoginRequired = useCallback(() => {
    setSignInPrompt({
      title: Constants.LOGIN_REQUIRED_TITLE,
      message: Constants.LOGIN_REQUIRED_MESSAGE,
    });
  }, []);

  const handleSignIn = useCallback(async () => {
    if (signInBusy) {
      return;
    }
    setSignInPrompt(null);
    setSignInError(null);
    setSignInBusy(true);
    try {
      const started = await startLogin({ suppressErrors: true });
      if (!started) {
        setSignInError('Could not start login. Please try again.');
        setSignInPrompt({
          title: 'Login failed',
          message: 'Could not start login. Please try again.',
        });
      }
    } catch (error: unknown) {
      recordError(error, 'Continue: login from protected action failed');
      setSignInError('Could not start login. Please try again.');
      setSignInPrompt({
        title: 'Login failed',
        message: 'Could not start login. Please try again.',
      });
    } finally {
      setSignInBusy(false);
    }
  }, [signInBusy]);

  useEffect(
    () => () => {
      if (loginPromptTimeoutRef.current !== null) {
        clearTimeout(loginPromptTimeoutRef.current);
        loginPromptTimeoutRef.current = null;
      }
    },
    []
  );

  const handleTabPress = useCallback(
    (tab: 'progress' | 'streak' | 'turns' | 'members') => {
      if (!isSignedIn && tab === 'turns') {
        // Keep the short delay so a tab tap has settled before presenting the
        // native alert, avoiding a pressed-tab animation underneath it.
        if (loginPromptTimeoutRef.current !== null) {
          clearTimeout(loginPromptTimeoutRef.current);
        }
        loginPromptTimeoutRef.current = setTimeout(() => {
          loginPromptTimeoutRef.current = null;
          handleLoginRequired();
        }, 1000);
        return;
      }
      trackEvent('TabSwitch', 'click', `switch to ${tab} tab`);
      setUiState((prev) => ({ ...prev, tabs: tab }));
      if (tab === 'members') {
        loadInviteStatus().catch(() => undefined);
      }

      // Continue stays mounted while its inner tabs change. Re-check the
      // membership endpoint here because it carries the precise reason when
      // a path was deleted or this member was removed elsewhere. `loadMembers`
      // routes those exact responses back to Home; without this call they
      // would only be noticed on a screen focus or a manual pull-to-refresh.
      // Members also asks for a path that has a link but nobody else yet:
      // someone may have just joined, and the tab is where that shows. Focus
      // no longer re-reads /members, so this tap was the only way to see it.
      if (tab === 'members' ? invitableId !== null : sehajPathId !== null) {
        loadMembers().catch((error: unknown) => {
          recordError(error, 'Continue: membership refresh after tab switch failed');
        });
      }
    },
    [handleLoginRequired, invitableId, isSignedIn, loadInviteStatus, loadMembers, sehajPathId]
  );

  const handlePathRenamePress = useCallback(() => {
    if (!canManagePath) {
      return;
    }
    setUiState((prev) => ({ ...prev, showPathRename: true }));
  }, [canManagePath]);

  const performLeavePath = useCallback(() => {
    if (sehajPathId === null) {
      return;
    }
    const mine = activeMembers.find((member) => member.isMine);
    if (!mine) {
      return;
    }
    leavePath(sehajPathId, mine.id)
      .then((result) => {
        if (result.ok) {
          trackSharedPathOutcome('MEMBER_LEAVE', 'success');
          // Leaving is a membership change, not a group deletion. Remove only
          // this device's local view after the server confirms the leave; the
          // remaining members keep their cached path and can continue using it.
          dispatch(removePathAndSyncState({ pathId }));
          // Home already exists below Continue in the normal flow. Replacing
          // Continue would create another Home and retain the stale stack.
          navigation.popTo(Routes.Home);
          return;
        }
        reportUnexpectedGroupRefusal('leave path', result, [404]);
        showErrorAlert(result.message);
      })
      .catch((error: unknown) => {
        recordError(error, 'Continue: leave path failed');
        showErrorAlert(ErrorConstants.FAILED_TO_LEAVE_PATH);
      });
  }, [activeMembers, dispatch, navigation, pathId, sehajPathId]);

  const deletePathForEveryone = useCallback(async (): Promise<boolean> => {
    if (sehajPathId === null) {
      return false;
    }
    const result = await deleteSharedPath(sehajPathId);
    if (!result.ok) {
      reportUnexpectedGroupRefusal('delete shared path', result, [404]);
      recordError(new Error(result.message), 'Continue: shared path delete failed', {
        pathId: String(pathId),
        sehajPathId,
        kind: result.kind,
      });
      return false;
    }
    trackSharedPathOutcome('DELETE_SHARED_PATH', 'success');
    // The server has committed the group tombstone. Drop this device's cached
    // copy now; connected members receive `path-deleted` and offline members
    // drop it on their next authoritative sync.
    dispatch(removePathAndSyncState({ pathId }));
    return true;
  }, [dispatch, pathId, sehajPathId]);

  const handleLeavePath = useCallback(() => {
    if (sehajPathId === null) {
      return;
    }
    const mine = activeMembers.find((member) => member.isMine);
    if (!mine) {
      return;
    }
    if (mine.role === 'ADMIN' && isLastActiveAdmin) {
      Alert.alert(Constants.LEAVE_PATH_ADMIN_TITLE, Constants.LEAVE_PATH_ADMIN_MESSAGE, [
        { text: Constants.CANCEL, style: 'cancel' },
        {
          text: Constants.MAKE_AN_ADMIN,
          onPress: () => handleTabPress('members'),
        },
      ]);
      return;
    }
    Alert.alert(Constants.LEAVE_PATH_TITLE, Constants.LEAVE_PATH_MESSAGE, [
      { text: Constants.CANCEL, style: 'cancel' },
      {
        text: Constants.LEAVE_PATH,
        style: 'destructive',
        onPress: performLeavePath,
      },
    ]);
  }, [activeMembers, handleTabPress, isLastActiveAdmin, performLeavePath, sehajPathId]);

  const handleMakeAdmin = useCallback(
    async (member: SehajPathMember) => {
      if (sehajPathId === null) {
        return;
      }
      try {
        const result = await makeMemberAdmin(sehajPathId, member.id);
        if (result.ok) {
          trackSharedPathOutcome('MEMBER_MAKE_ADMIN', 'success');
          await loadMembers();
        } else {
          reportUnexpectedGroupRefusal('make member admin', result, [404]);
          showErrorAlert(result.message);
        }
      } catch (error: unknown) {
        recordError(error, 'Continue: make member admin failed');
        showErrorAlert(ErrorConstants.FAILED_TO_UPDATE_MEMBER_ROLE);
      }
    },
    [loadMembers, sehajPathId]
  );

  const handleToggleAdmin = useCallback(
    async (member: SehajPathMember) => {
      if (sehajPathId === null) {
        return;
      }
      try {
        const result = await setMemberAdmin(sehajPathId, member.id, member.role !== 'ADMIN');
        if (result.ok) {
          trackSharedPathOutcome(
            member.role === 'ADMIN' ? 'MEMBER_REMOVE_ADMIN' : 'MEMBER_MAKE_ADMIN',
            'success'
          );
          // The role endpoint returns the changed membership. Use it straight
          // away so the Admin label and available actions do not wait for a
          // second members-list request to complete.
          setMembers((current) =>
            current.map((entry) => (entry.id === member.id ? result.data : entry))
          );
          loadMembers().catch((error: unknown) => {
            recordError(error, 'Continue: refresh members after role update failed');
          });
        } else {
          reportUnexpectedGroupRefusal('update member role', result, [404]);
          showErrorAlert(result.message);
        }
      } catch (error: unknown) {
        recordError(error, 'Continue: update member role failed');
        showErrorAlert(ErrorConstants.FAILED_TO_UPDATE_MEMBER_ROLE);
      }
    },
    [loadMembers, sehajPathId]
  );

  const handleRemoveMember = useCallback(
    (member: SehajPathMember) => {
      if (sehajPathId === null) {
        return;
      }
      Alert.alert('Remove member?', `${member.displayLabel} will leave this path.`, [
        { text: Constants.CANCEL, style: 'cancel' },
        {
          text: 'Remove member',
          style: 'destructive',
          onPress: () => {
            removeMember(sehajPathId, member.id)
              .then((result) => {
                if (result.ok) {
                  trackSharedPathOutcome('MEMBER_REMOVE', 'success');
                  const remainingMembers = members.filter((entry) => entry.id !== member.id);
                  const returnedToPersonal =
                    remainingMembers.length === 1 && remainingMembers[0]?.isMine === true;

                  // The server converts a path with only its owner remaining
                  // back to PERSONAL and revokes its old invite links. Do not
                  // immediately request the group-only members endpoint: it
                  // correctly answers 404 for a personal path, but that used
                  // to leave the admin staring at a misleading retry error.
                  if (returnedToPersonal) {
                    membersLoadVersionRef.current += 1;
                    inviteStatusLoadVersionRef.current += 1;
                    setMembers([]);
                    setMembersLoaded(true);
                    setMembersError(null);
                    setInviteStatus('none');
                    dispatch(setPathShared({ pathId, shared: false }));
                    return;
                  }

                  setMembers(remainingMembers);
                  setMembersError(null);
                  loadMembers().catch((error: unknown) => {
                    recordError(error, 'Continue: failed to refresh members after removal');
                  });
                  return;
                }
                reportUnexpectedGroupRefusal('remove member', result, [404]);
                showErrorAlert(result.message);
              })
              .catch((error: unknown) => {
                recordError(error, 'Continue: remove member failed');
                showErrorAlert(ErrorConstants.FAILED_TO_REMOVE_MEMBER);
              });
          },
        },
      ]);
    },
    [dispatch, loadMembers, members, pathId, sehajPathId]
  );

  const backTarget = useMemo(
    () =>
      continueBackTarget({
        isFromPath,
        returnToReader,
        pathId,
        liveSessionId: liveReader?.sessionId,
      }),
    [isFromPath, returnToReader, pathId, liveReader?.sessionId]
  );

  const handleBackPress = useCallback(() => {
    if (backTarget.kind === 'back-to-reader') {
      navigation.goBack();
      return;
    }

    if (backTarget.kind === 'reopen-reader') {
      // Once back in the reader, a later return here is an ordinary one.
      navigation.setParams({ returnToReader: undefined });
      navigation.push(Routes.Path, backTarget.reader);
      return;
    }

    navigation.popTo(Routes.Home);
  }, [navigation, backTarget]);

  let backLabel: string = Constants.HOME;
  let backA11yLabel = 'Back to home';
  let backA11yHint = 'Tap to go back to home screen';
  if (backTarget.kind === 'back-to-reader') {
    backLabel = Constants.BACK_TO_PATH;
    backA11yLabel = Constants.BACK_TO_PATH;
    backA11yHint = 'Tap to go back to the path screen';
  } else if (backTarget.kind === 'reopen-reader') {
    backLabel = Constants.GO_TO_PATH;
    backA11yLabel = Constants.GO_TO_PATH;
    backA11yHint = 'Tap to open the path where you were reading';
  }

  const progressText = useMemo(
    () => [
      Constants.YOU_ARE_ON_ANG_NUMBER,
      <ImportantText
        key="ang"
        importantText={`${pathState.pathAng}`}
        importantTextStyles={ContinueScreenStyles.impTextContainer}
      />,
      Constants.HAVE_COMPLETED,
      <ImportantText
        key="percentage"
        importantText={`${pathState.pathPercentage}%`}
        importantTextStyles={ContinueScreenStyles.impTextContainer}
      />,
      Constants.SRI_SEHAJ_PATH,
    ],
    [pathState.pathAng, pathState.pathPercentage]
  );

  const completionText = useMemo(
    () => [
      Constants.STARTED_PATH,
      <ImportantText key="days" importantText={`${pathState.daysAgo} days `} />,
      Constants.AVERAGE_ABOUT,
      <ImportantText key="average" importantText={`${pathState.averageAngs} angs a day. `} />,
      Constants.COMPLETION_SEHAJ_PATH,
      <ImportantText key="finish" importantText={`${pathState.finishDate} 🎯 .`} />,
    ],
    [pathState.daysAgo, pathState.averageAngs, pathState.finishDate]
  );
  return (
    <SafeAreaView style={SafeAreaStyle.safeAreaView} edges={EDGES_ALL_SIDES}>
      <BackgroundImage
        source={ContinueScreenBackground}
        style={ContinueScreenStyles.backgroundImage}
      >
        <ScrollView
          style={ContinueScreenStyles.scrollView}
          contentContainerStyle={ContinueScreenStyles.scrollContainer}
          showsVerticalScrollIndicator={false}
          alwaysBounceVertical={true}
          overScrollMode="auto"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                handleRefresh().catch(() => undefined);
              }}
              tintColor={UIConstants.PRIMARY_COLOR}
              titleColor={UIConstants.PRIMARY_COLOR}
              colors={[UIConstants.PRIMARY_COLOR]}
            />
          }
        >
          <View style={ContinueScreenStyles.container}>
            <View style={ContinueScreenStyles.navRow}>
              <BackButton
                style={ContinueScreenStyles.navContainer}
                onPress={handleBackPress}
                accessibilityLabel={backA11yLabel}
                accessibilityHint={backA11yHint}
              >
                <NavContent text={backLabel} />
              </BackButton>
              {matchedPath && canManagePath ? (
                <PathOptionsMenu
                  pathId={pathId}
                  pathName={displayedPathName}
                  canDelete={canManagePath}
                  onDelete={sehajPathId !== null ? deletePathForEveryone : undefined}
                  onLeave={sehajPathId !== null ? performLeavePath : undefined}
                  leaveRequiresAdminTransfer={isLastActiveAdmin}
                  onMakeAdmin={() => handleTabPress('members')}
                  onDeleted={() => navigation.popTo(Routes.Home, { pathDeleted: true })}
                  onDeletingChange={(deleting) => {
                    isDeletingRef.current = deleting;
                  }}
                />
              ) : null}
            </View>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={ContinueScreenStyles.tabsScroll}
              contentContainerStyle={ContinueScreenStyles.tabsContainer}
            >
              <Pressable
                style={uiState.tabs === 'progress' ? ContinueScreenStyles.tabActive : null}
                onPress={() => handleTabPress('progress')}
                onLongPress={() => handleTabPress('progress')}
                accessibilityLabel="Progress tab"
                accessibilityRole="tab"
                accessibilityState={{ selected: uiState.tabs === 'progress' }}
                accessibilityHint="Tap to view progress information"
              >
                <Text
                  style={[
                    ContinueScreenStyles.tabText,
                    uiState.tabs === 'progress'
                      ? ContinueScreenStyles.tabTextActive
                      : ContinueScreenStyles.tabTextInactive,
                  ]}
                >
                  {Constants.PROGRESS_TAB}
                </Text>
              </Pressable>
              <Pressable
                style={uiState.tabs === 'streak' ? ContinueScreenStyles.tabActive : null}
                onPress={() => handleTabPress('streak')}
                onLongPress={() => handleTabPress('streak')}
                accessibilityLabel="Streak tab"
                accessibilityRole="tab"
                accessibilityState={{ selected: uiState.tabs === 'streak' }}
                accessibilityHint="Tap to view streak information"
              >
                <Text
                  style={[
                    ContinueScreenStyles.tabText,
                    uiState.tabs === 'streak'
                      ? ContinueScreenStyles.tabTextActive
                      : ContinueScreenStyles.tabTextInactive,
                  ]}
                >
                  {Constants.STREAKS_TAB}
                </Text>
              </Pressable>
              {showTurnsTab && (
                <Pressable
                  style={uiState.tabs === 'turns' ? ContinueScreenStyles.tabActive : null}
                  onPress={() => handleTabPress('turns')}
                  onLongPress={() => handleTabPress('turns')}
                  accessibilityLabel="Turns tab"
                  accessibilityRole="tab"
                  accessibilityState={{ selected: uiState.tabs === 'turns' }}
                  accessibilityHint="Tap to view the reading turns"
                >
                  <Text
                    style={[
                      ContinueScreenStyles.tabText,
                      uiState.tabs === 'turns'
                        ? ContinueScreenStyles.tabTextActive
                        : ContinueScreenStyles.tabTextInactive,
                    ]}
                  >
                    {Constants.TURNS_TAB}
                  </Text>
                </Pressable>
              )}
              <Pressable
                style={uiState.tabs === 'members' ? ContinueScreenStyles.tabActive : null}
                onPress={() => handleTabPress('members')}
                onLongPress={() => handleTabPress('members')}
                accessibilityLabel="Members tab"
                accessibilityRole="tab"
                accessibilityState={{ selected: uiState.tabs === 'members' }}
                accessibilityHint="Tap to view the path members"
              >
                <Text
                  style={[
                    ContinueScreenStyles.tabText,
                    uiState.tabs === 'members'
                      ? ContinueScreenStyles.tabTextActive
                      : ContinueScreenStyles.tabTextInactive,
                  ]}
                >
                  {Constants.MEMBERS_TAB}
                </Text>
              </Pressable>
            </ScrollView>
            {uiState.tabs === 'progress' && (
              <>
                <Pressable
                  style={ContinueScreenStyles.sehajHeadingContainer}
                  onPress={handlePathRenamePress}
                  onLongPress={handlePathRenamePress}
                  accessibilityLabel={`Path name: ${displayedPathName}`}
                  accessibilityRole="button"
                  accessibilityHint={canManagePath ? 'Tap to rename this path' : undefined}
                >
                  <SecondaryHeading
                    text={displayedPathName}
                    textStyles={ContinueScreenStyles.sehajHeading}
                  />
                </Pressable>
                <ImportantText
                  importantText={Constants.WAHEGURU_JI_KA_KHALSA_WAHEGURU_JI_KI_FATEH}
                  importantTextStyles={ContinueScreenStyles.waheguruHeading}
                />
                {hasActiveSharedSession && (
                  <View style={ContinueScreenStyles.liveReaderCard}>
                    {liveReader.member && avatarUrlFor(sehajPathId, liveReader.member) ? (
                      <Image
                        source={{
                          uri: avatarUrlFor(sehajPathId, liveReader.member) as string,
                          headers: avatarHeaders(),
                        }}
                        style={ContinueScreenStyles.liveReaderAvatar}
                      />
                    ) : (
                      <View
                        style={[
                          ContinueScreenStyles.liveReaderAvatar,
                          ContinueScreenStyles.liveReaderFallback,
                        ]}
                      >
                        <Text style={ContinueScreenStyles.liveReaderInitial}>
                          {initialOf(liveReader.label)}
                        </Text>
                      </View>
                    )}
                    <View style={ContinueScreenStyles.liveReaderCopy}>
                      <Text style={ContinueScreenStyles.liveReaderName} numberOfLines={1}>
                        {liveReader.label} is Reading
                      </Text>
                      <Text style={ContinueScreenStyles.liveReaderTime}>{liveReaderTime}</Text>
                    </View>
                    <View style={ContinueScreenStyles.liveBadge}>
                      <Text style={ContinueScreenStyles.liveBadgeText}>● LIVE</Text>
                    </View>
                  </View>
                )}
                {hasActiveSharedSession && previewLines.length > 0 && (
                  <>
                    <View style={ContinueScreenStyles.previewCard}>
                      <ScrollView
                        ref={previewScrollRef}
                        scrollEnabled={false}
                        showsVerticalScrollIndicator={false}
                        onContentSizeChange={() => {
                          previewScrollRef.current?.scrollTo({
                            y: previewScrollPosition,
                            animated: false,
                          });
                        }}
                      >
                        {previewLines.map((line, index) => (
                          <Text
                            key={`${previewAng}-${index}`}
                            style={ContinueScreenStyles.previewLine}
                          >
                            {line}
                          </Text>
                        ))}
                      </ScrollView>
                    </View>
                  </>
                )}
                {hasActiveSharedSession && (
                  <Text style={ContinueScreenStyles.liveReaderAng}>
                    {/* The socket position wins over the REST session snapshot. */}
                    Ang {previewAng}
                  </Text>
                )}
              </>
            )}

            {uiState.tabs === 'progress' && hasActiveSharedSession && (
              <SecondaryButton
                onPress={handleContinue}
                buttonText={continueButtonText}
                buttonIcon={<ContinueIcon />}
                buttonStyle={ContinueScreenStyles.continueButton}
                buttonIconStyle={ContinueScreenStyles.continueButtonIcon}
              />
            )}

            {pathState.showData ? (
              <>
                {uiState.tabs === 'progress' && (
                  <>
                    <SimpleText
                      simpleText={progressText}
                      simpleTextStyle={ContinueScreenStyles.textStyle}
                    />
                    <SimpleText simpleText={completionText} />
                  </>
                )}
                {uiState.tabs === 'streak' && (
                  <>
                    <View style={ContinueScreenStyles.streakContainer}>
                      <View style={ContinueScreenStyles.streakValueContainer}>
                        {uiState.streakValue === null ? (
                          <ActivityIndicator color={UIConstants.PRIMARY_COLOR} />
                        ) : (
                          <SecondaryHeading
                            text={uiState.streakValue.toString()}
                            textStyles={ContinueScreenStyles.streakText}
                          />
                        )}
                        <Image
                          source={require('@assets/Images/Streak.png')}
                          style={ContinueScreenStyles.streakIcon}
                        />
                      </View>
                      <Text style={ContinueScreenStyles.streakTagLine}>Current Streak</Text>
                    </View>
                    <Calender
                      pathId={pathId}
                      sharedPathId={sehajPathId ?? undefined}
                      streak={streak}
                      onStreakUpdate={handleStreakUpdate}
                    />
                    <SecondaryButton
                      onPress={handleContinue}
                      buttonText={continueButtonText}
                      buttonIcon={<ContinueIcon />}
                      buttonStyle={ContinueScreenStyles.continueButton}
                      buttonIconStyle={ContinueScreenStyles.continueButtonIcon}
                    />
                  </>
                )}
              </>
            ) : (
              // The ten-ang gate is about PROGRESS statistics — an average and a
              // projected finish date mean nothing from a standing start. It is
              // not a gate on the path itself, so the schedule is rendered
              // outside it: whose turn it is has nothing to do with how far
              // anybody has read, and a group booking its first turns has read
              // nothing yet by definition.
              uiState.tabs !== 'turns' &&
              uiState.tabs !== 'members' && (
                <Text style={ContinueScreenStyles.complete10Angs}>
                  {Constants.COMPLETE_10_ANGS}
                </Text>
              )
            )}

            {uiState.tabs === 'progress' && liveReader === null && (
              <SecondaryButton
                onPress={handleContinue}
                buttonText={continueButtonText}
                buttonIcon={<ContinueIcon />}
                buttonStyle={ContinueScreenStyles.continueButton}
                buttonIconStyle={ContinueScreenStyles.continueButtonIcon}
              />
            )}

            {showTurnsContent && (
              <TurnsTab
                initialStartsAt={turnStartsAt}
                notificationTapAt={notificationTapAt}
                sehajPathId={sehajPathId}
                members={membersForDisplay}
                avatarUriFor={(member) => avatarUrlFor(sehajPathId, member)}
                onBookSlot={(startsAt, day) =>
                  navigation.navigate(Routes.ChooseSlot, {
                    sehajPathId,
                    pathId,
                    ...(startsAt ? { initialStartsAt: startsAt.toISOString() } : {}),
                    ...(!startsAt && day ? { initialDay: day.toISOString() } : {}),
                  })
                }
                onFollow={() => {
                  trackSharedPathOutcome('READ_ALONG', 'success');
                  navigation.push('Path', { pathId, live: { sehajPathId, driving: false } });
                }}
                onTakeTurn={async (slot) => {
                  const { outcome, session } = await takeRecurringTurn(
                    sehajPathId,
                    slot.id,
                    members
                  );
                  if (outcome !== null) {
                    trackSharedPathOutcome(outcome, 'success');
                  }
                  navigation.push('Path', {
                    pathId,
                    live: {
                      sehajPathId,
                      driving: true,
                      sessionId: session.id,
                      startAng: session.startAng,
                      startedAt: session.startedAt,
                      slotEndsAt: session.slotEndsAt,
                    },
                  });
                }}
                onCancelSlot={async (slot, scope) => {
                  const result = await cancelSlot(sehajPathId, slot.id, scope);
                  if (!result.ok) {
                    throw new Error(result.message);
                  }
                  trackSharedPathOutcome('TURN_DELETE', 'success');
                }}
                onPlanChanged={() => {
                  loadUpcomingTurn().catch((error: unknown) => {
                    recordError(error, 'Continue: deleted-turn upcoming refresh failed');
                  });
                }}
                onEditSlot={(slot) =>
                  navigation.navigate(Routes.ChooseSlot, {
                    sehajPathId,
                    pathId,
                    slotId: slot.id,
                    isRecurring: isRecurringTurn(slot),
                    initialRecurrenceRule: slot.recurrenceRule,
                    initialStartsAt: slot.startsAt,
                    initialDurationMinutes: Math.max(
                      15,
                      Math.round(differenceInMinutes(slot.endsAt, slot.startsAt))
                    ),
                  })
                }
                canManageSlots={canManagePath}
              />
            )}

            {showUpcomingTurns && (
              <View style={ContinueScreenStyles.upcomingTurnSection}>
                <Text style={ContinueScreenStyles.upcomingTurnTitle}>Upcoming turns</Text>
                {upcomingTurnsLoading ? (
                  <View style={ContinueScreenStyles.upcomingTurnLoading}>
                    <ActivityIndicator color={ContinueScreenStyles.upcomingTurnTitle.color} />
                    <Text style={ContinueScreenStyles.noUpcomingTurns}>
                      {Constants.LOADING_TURNS}
                    </Text>
                  </View>
                ) : upcomingTurn ? (
                  <View style={ContinueScreenStyles.upcomingTurnCard}>
                    <View style={ContinueScreenStyles.upcomingTurnHeader}>
                      <Text style={ContinueScreenStyles.upcomingTurnLabel}>
                        {formatUpcomingTurnDay(upcomingTurn.startsAt)}
                      </Text>
                      <Text style={ContinueScreenStyles.upcomingTurnLabel}>
                        {formatTurnTimeRange(upcomingTurn.startsAt, upcomingTurn.endsAt)}
                      </Text>
                    </View>
                    <Text style={ContinueScreenStyles.upcomingTurnReader}>
                      {upcomingTurnMember?.displayLabel ?? upcomingTurn.readerLabel}
                    </Text>
                  </View>
                ) : (
                  <Pressable
                    onPress={() => openTurns(true)}
                    accessibilityRole="button"
                    accessibilityLabel={`${Constants.NO_UPCOMING_SLOTS} ${Constants.ADD_TURN}`}
                  >
                    <Text style={ContinueScreenStyles.noUpcomingTurns}>
                      {Constants.NO_UPCOMING_SLOTS}{' '}
                      <Text style={ContinueScreenStyles.addTurnLink}>{Constants.ADD_TURN}</Text>
                    </Text>
                  </Pressable>
                )}
              </View>
            )}

            {/* Sits below the reading action, matching where the group belongs
                in the hierarchy: the path first, the people around it second. */}
            {uiState.tabs === 'members' && (
              <MembersRow
                members={membersForDisplay}
                membersError={membersError}
                onRetryMembers={() => {
                  loadMembers().catch((error: unknown) => {
                    recordError(error, 'Continue: retry loading members failed');
                  });
                }}
                avatarUriFor={
                  invitableId ? (member) => avatarUrlFor(invitableId, member) : undefined
                }
                onShare={handleSharePath}
                inviteStatus={inviteStatus}
                inviteExpiryHours={inviteExpiryHours}
                onInviteExpiryChange={setInviteExpiryHours}
                onCreateInvite={handleCreateInvite}
                onLeave={sehajPathId !== null ? handleLeavePath : undefined}
                canManageMembers={canManagePath || !isSignedIn}
                showActions={invitableId !== null || sehajPathId === null}
                onMakeAdmin={handleMakeAdmin}
                onToggleAdmin={handleToggleAdmin}
                onRemoveMember={handleRemoveMember}
              />
            )}

            {showMemberSummary && (
              <Pressable
                style={ContinueScreenStyles.memberSummary}
                onPress={() => handleTabPress('members')}
                accessibilityRole="button"
                accessibilityLabel={`This Sehaj Path is being done by ${activeMembers.length} people`}
              >
                <Text style={ContinueScreenStyles.memberSummaryText}>
                  This Sehaj Path is being done by{' '}
                  <Text style={ContinueScreenStyles.memberSummaryCount}>
                    {`${activeMembers.length}\u00A0people.`}
                  </Text>
                </Text>
              </Pressable>
            )}
          </View>
        </ScrollView>
      </BackgroundImage>
      {invitableId !== null && inviteOpen && (
        <InviteSheet
          visible={inviteOpen}
          sehajPathId={invitableId}
          localPathId={groupMetaShared === true ? undefined : pathId}
          onClose={() => {
            setInviteOpen(false);
            setInviteAutoCreate(false);
          }}
          onShared={() => {
            loadMembers().catch(() => undefined);
            loadInviteStatus().catch(() => setInviteStatus('unknown'));
          }}
          onCreated={() => {
            // Invalidate any status request started while the sheet was
            // opening, then update the action synchronously for the close-
            // sheet path. A later focus refresh can still verify the server.
            inviteStatusLoadVersionRef.current += 1;
            setInviteStatus('active');
            loadMembers().catch(() => undefined);
          }}
          onSignIn={handleSignIn}
          autoCreate={inviteAutoCreate}
          initialExpiryHours={inviteExpiryHours}
        />
      )}
      <LoginRequiredDialog
        visible={signInPrompt !== null}
        onClose={() => {
          if (!signInBusy) {
            setSignInPrompt(null);
            setSignInError(null);
          }
        }}
        onLogin={handleSignIn}
        loading={signInBusy}
        error={signInError}
        title={signInPrompt?.title}
        message={signInPrompt?.message}
      />
      {uiState.showPathRename && canManagePath && (
        <PathRename
          pathId={pathId}
          initialPathName={displayedPathName}
          setPathRename={(show) => setUiState((prev) => ({ ...prev, showPathRename: show }))}
          setPathName={(name) => setPathState((prev) => ({ ...prev, pathName: name }))}
        />
      )}
    </SafeAreaView>
  );
};
