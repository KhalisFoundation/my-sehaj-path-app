# Social Mode Stacked PR Handoff

## Overview

The existing `social-mode` implementation has been reconstructed into exactly five local, stacked branches without changing product behavior. No branch was pushed and no pull request was created.

The local `dev` branch is stale (`e3a1f18`), so the first branch was constructed from the existing `origin/dev` remote-tracking reference (`e165e16`), which is the current base already contained by `social-mode`. The GitHub target branch remains `dev`.

The final branch and the original reference implementation have the same Git tree:

```text
social-mode tree:           5669c544d1da6546155085592f77e47db7b0f332
social/05-integration tree: 5669c544d1da6546155085592f77e47db7b0f332
```

Recommended merge order:

1. `social/01-foundation`
2. `social/02-management`
3. `social/03-turns`
4. `social/04-live-reading`
5. `social/05-integration`

## PR 1 — Shared Path Foundation

- Title: `feat(social): add shared path foundation and synchronization`
- Head: `social/01-foundation`
- Target base: `dev`
- Local construction base: `origin/dev` at `e165e16`
- Commits:
  - `8c915cd feat(social): add shared path API foundation`
  - `2d0899a feat(social): integrate shared paths with synchronization`
- Size: 27 files, 10,481 insertions, 1,509 deletions

### Summary

Introduces the shared-path API, domain models, Redux/store foundation, server-response application, persistence, and offline synchronization integration required by all later Social Mode work.

### Main functionality

- Shared-path API contracts and generated API types.
- Shared path state, persistence, commands, and sync serialization.
- Server-response handling and outbox coordination.
- Backward-compatible integration with personal-path synchronization.
- Foundational state and synchronization tests.

### Notable files

- `api-spec/openapi.json`
- `api/config.ts`
- `store/groupApi.ts`
- `store/groupPaths.ts`
- `store/applyServerResponse.ts`
- `store/commands.ts`
- `store/outboxCoordinator.ts`
- `store/syncFormat.ts`
- Related store slices and tests

### Dependency

None beyond `dev`; this is the base of the stack.

### Validation

- TypeScript: passed.
- Changed TypeScript/TSX lint: passed.
- `git diff --check`: passed.
- Targeted Jest: 10 suites passed; 261 tests passed.

### Manual testing recommendations

- Open and update an existing personal path while offline and after reconnecting.
- Confirm existing personal-path progress synchronizes without data loss.
- Sign in with an account containing shared-path server data and confirm hydration.

### Known issues

None identified for this branch.

## PR 2 — Shared Paths, Members & Invites

- Title: `feat(social): add shared path management and invitations`
- Head: `social/02-management`
- Target base: `social/01-foundation`
- Commits:
  - `d417062 feat(social): add member and invitation components`
  - `3da0f4a feat(social): add shared path management and invite flows`
- Size: 55 files, 4,467 insertions, 185 deletions

### Summary

Adds shared-path creation and navigation, member and role management, invitation generation, joining, authentication continuation, and invite deep-link handling.

### Main functionality

- Create and open shared paths.
- Display members, roles, avatars, and role-dependent actions.
- Generate and present invitation links.
- Join a shared path through an invite.
- Resume invitation flows through authentication and deep links.

### Notable files

- `screens/CreatePath.tsx`
- `screens/GroupPath.tsx`
- `screens/InviteMember.tsx`
- `screens/JoinPath.tsx`
- `components/InviteSheet.tsx`
- `components/MembersRow.tsx`
- `components/MemberAvatars.tsx`
- `components/SuggestedMembersSheet.tsx`
- `store/inviteLink.ts`
- `navigation/linking.ts`
- `auth/startLogin.ts`

### Dependency

Requires PR 1 shared-path models, API calls, persistence, and synchronization.

### Validation

- TypeScript: passed.
- Changed TypeScript/TSX lint: passed.
- `git diff --check`: passed.
- Targeted Jest: 6 of 7 suites passed; 62 tests passed and 2 failed.
- The two failures are reference-test mock defects in `__tests__/screens/InviteMember.test.tsx`: its `store/groupApi` mock omits `reportUnexpectedGroupRefusal`, which the unchanged implementation calls. Product code was not altered to hide this issue.

### Manual testing recommendations

- Create a shared path, invite a signed-in and signed-out user, and join through the link.
- Verify owner/member roles and permitted actions.
- Verify cold- and warm-start invite links and authentication return routing.
- Confirm personal-path creation and navigation remain unchanged.

### Known issues

The `InviteMember` test mock needs a future test-only correction if the reference branch is allowed to change.

## PR 3 — Turn Planning & Scheduling

- Title: `feat(social): add shared path turn scheduling`
- Head: `social/03-turns`
- Target base: `social/02-management`
- Commit:
  - `434b6fe feat(social): add shared path turn scheduling`
- Size: 23 files, 2,403 insertions, 1 deletion

### Summary

Adds turn availability, calendar scheduling, booking, editing, cancellation, and synchronized schedule presentation without changing the existing scheduling rules.

### Main functionality

- Choose available dates, times, and durations.
- Book, edit, and cancel shared-path turns.
- Display member schedules and turn state.
- Enforce existing overlap, availability, and permission rules.
- Synchronize scheduling events through the shared-path store.

### Notable files

- `screens/ChooseSlot.tsx`
- `components/TurnsTab.tsx`
- `components/Calender.tsx`
- `store/slotAvailability.ts`
- `store/planEvents.ts`
- `utils/dateTime.ts`
- Scheduling portions of shared path screens and store integration

### Dependency

Requires PR 2 shared paths, members, roles, and management screens.

### Validation

- TypeScript: passed.
- Changed TypeScript/TSX lint: passed.
- `git diff --check`: passed.
- Targeted Jest: 4 suites passed; 33 tests passed.

### Manual testing recommendations

- Add turns across day boundaries and around existing booked turns.
- Edit and delete a turn and confirm the schedule refreshes immediately.
- Verify permissions for owners, turn holders, and other members.
- Exercise narrow phones, tablets/foldables, portrait, and landscape layouts.

### Known issues

None identified for this branch.

## PR 4 — Live Reading & Read Along

- Title: `feat(social): add realtime shared reading sessions`
- Head: `social/04-live-reading`
- Target base: `social/03-turns`
- Commits:
  - `64b5c3a feat(social): implement realtime reading sessions`
  - `0f757b8 feat(social): integrate reader and follower experiences`
- Size: 41 files, 6,489 insertions, 309 deletions

### Summary

Adds realtime reader/follower coordination, synchronized reading position, session lifecycle, handoff behavior, reconnect handling, and the shared reading UI integration.

### Main functionality

- Start, join, follow, and finish live reading sessions.
- Synchronize the active reader and reading position.
- Preserve turn-holder priority and reader handoff behavior.
- Recover from disconnects and clean up sessions.
- Keep existing personal reading behavior available.

### Notable files

- `store/liveSession.ts`
- `hooks/useLiveReading.ts`
- `hooks/useReadingSession.ts`
- `components/PathLiveStatus.tsx`
- `components/PathReader.tsx`
- `components/FinishReadingSheet.tsx`
- `screens/Continue.tsx`
- Reader-related portions of shared path screens

### Dependency

Requires PR 3 turn-holder and scheduling state in addition to the earlier shared-path stack.

### Validation

- TypeScript: passed.
- Changed TypeScript/TSX lint: passed.
- `git diff --check`: passed.
- Targeted Jest: 4 of 5 suites passed; 79 tests passed and 4 failed.
- Failures reproduce reference-test issues in `GroupPath.test.tsx`: the test expects `Follow along` while the implementation renders `Read along`, and its `store/groupApi` mock omits `reportUnexpectedGroupRefusal`. React `act(...)` warnings are also emitted by that suite.

### Manual testing recommendations

- Use two devices/accounts to test reader/follower position updates.
- Test reader handoff with and without the current turn holder.
- Disconnect and reconnect each participant during a session.
- Finish a session from each supported flow and verify cleanup.
- Verify an existing personal path can still be read and resumed.

### Known issues

The stale `GroupPath` assertions/mocks should be corrected in a separate test-only change if modification of the reference tree is approved.

## PR 5 — Notifications, UI & Final Integration

- Title: `feat(social): add notifications and finalize shared path experience`
- Head: `social/05-integration`
- Target base: `social/04-live-reading`
- Commit:
  - `8aae49a feat(social): add notifications and finalize shared paths`
- Size: 51 files, 1,196 insertions, 470 deletions

### Summary

Adds push notification handling and navigation, native notification configuration, final shared-path UI and synchronization notices, and the remaining integration changes from the released implementation.

This branch is based on PR 4 to preserve a valid stack, but its completed tree is populated from and exactly matches the untouched `social-mode` branch.

### Main functionality

- Push event handling and notification-tap routing.
- Android and iOS notification configuration.
- Remaining application-level shared-path integration.
- Sync status, error notices, and final released UX refinements.
- Remaining tests, mocks, dependencies, and native build configuration.

### Notable files

- `utils/pushNotifications.ts`
- `utils/pushEvents.ts`
- `navigation/pushTapRouter.ts`
- `App.tsx`
- `index.js`
- `components/SyncPopup.tsx`
- `components/SyncStatusNotice.tsx`
- Android and iOS application configuration

### Dependency

Requires all previous PRs. It is intentionally based on `social/04-live-reading`; branching directly from `social-mode` would break the requested stacked ancestry.

### Validation

- TypeScript: passed.
- Changed TypeScript/TSX lint: passed.
- `git diff --check`: passed.
- Full Jest, rerun identically on both `social-mode` and `social/05-integration`: 70 of 72 suites passed; 929 tests passed, 6 failed, and 1 was skipped (936 total).
- Both failing suites are the already documented `InviteMember` and `GroupPath` reference-test defects; no split-specific regression was found.
- Android debug build: passed (`:app:assembleDebug`, 473 tasks).
- CocoaPods installation: passed (95 dependencies and 110 pods installed). It warned that Firebase CocoaPods will be deprecated after October 2026 and reported existing script-phase warnings.
- iOS simulator build: attempted with Xcode 27.1 and failed before compiling application sources because generated pod targets declare deployment targets below Xcode 27.1's supported iOS 15.0 minimum. Affected targets include Promises, AsyncStorage resources, RNSVG filters, GoogleDataTransport, GoogleUtilities, and nanopb. This is an existing toolchain/pod compatibility issue, not a stack difference.
- Final source-tree comparison: passed; `git diff --exit-code social-mode social/05-integration` produces no differences.
- Stack ancestry: all five ancestry checks passed.

### Manual testing recommendations

- Test foreground, background, terminated-app, and tapped push notifications on both platforms.
- Verify each notification routes to the intended path/session.
- Run the complete create, invite, join, schedule, read-along, finish, and delete flow.
- Verify offline changes synchronize after reconnecting.
- Re-run the iOS build with an Xcode/pod combination whose supported deployment range includes the pod targets, or update pod deployment targets in a separately approved change.

### Known issues

- Two existing test suites require test-only mock/assertion maintenance.
- Xcode 27.1 rejects several dependency deployment targets below iOS 15. No source workaround was added because this task requires an exact behavioral and tree match.

## Branch ancestry verified

```text
origin/dev
 └── social/01-foundation
      └── social/02-management
           └── social/03-turns
                └── social/04-live-reading
                     └── social/05-integration
```

All branches and commits are local only. The original `social-mode` branch and its history were not modified.
