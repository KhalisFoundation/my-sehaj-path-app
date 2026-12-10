import type { AccessibleSehajPath, SehajPath, SehajPathSyncResult } from '@api/generated/types.gen';
import {
  sehajPathMembersControllerFindAccessible,
  sehajPathSettingsControllerGet,
} from '@api/generated/sdk.gen';
import { makeStore, removePathAndSyncState } from '../../store';
import {
  applyServerPath,
  applySyncResult,
  captureSyncSnapshot,
  ensureAccessiblePath,
  reconcileDeletions,
  refreshPathsFromServer,
} from '../../store/applyServerResponse';
import { setActiveReaderPath } from '../../store/syncLifecycle';
import {
  addPath,
  applyServerPathData,
  renamePath,
  setScrollPosition,
} from '../../store/slices/pathsSlice';
import { setSignedIn } from '../../store/slices/authSlice';
import { setLarivaar } from '../../store/slices/settingsSlice';
import {
  ackServerPath,
  clearSettingsIfUnchanged,
  hydrateEmptySync,
  markSettingsDirty,
  setPathShared,
  setAccount,
  upsertMeta,
} from '../../store/slices/syncSlice';
import { clearCurrentToken } from '../../auth/tokenUtils';
import type { DateData, PathData } from '../../types';

jest.mock('@api/generated/sdk.gen', () => ({
  sehajPathSettingsControllerGet: jest.fn(),
  sehajPathMembersControllerFindAccessible: jest.fn(),
}));
jest.mock('../../auth/tokenUtils', () => ({
  clearCurrentToken: jest.fn().mockResolvedValue(true),
}));
jest.mock('../../utils/crashlytics', () => ({
  recordError: jest.fn(),
  logBreadcrumb: jest.fn(),
  allowCrashReporting: jest.fn(),
  testCrash: jest.fn(),
}));

// Legacy-shaped fixtures remain convenient for the personal-path merge tests.
// They are translated inside the V2 mock; production code never calls /paths.
const mockFindAll = jest.fn();
const mockAccessible = sehajPathMembersControllerFindAccessible as jest.Mock;
const mockGetSettings = sehajPathSettingsControllerGet as jest.Mock;
const mockClearToken = clearCurrentToken as jest.Mock;

function accessibleFromLegacy(path: SehajPath): AccessibleSehajPath {
  return {
    id: `group-${path.pathId}`,
    pathId: path.pathId,
    name: path.name,
    angNumber: path.angNumber,
    verseId: path.verseId,
    scrollPosition: path.scrollPosition,
    progress: path.progress,
    readDates: path.readDates,
    completionDate: path.completionDate,
    startDate: path.startDate,
    createdAt: path.createdAt,
    updatedAt: path.updatedAt,
    sharing: 'PERSONAL',
    relationship: 'OWNER',
    stateVersion: 0,
    memberCount: 0,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockFindAll.mockReset();
  mockAccessible.mockReset();
  mockAccessible.mockImplementation(async () => {
    const result = await mockFindAll();
    if (!result?.data) {
      return result ?? { data: [], error: undefined, response: { status: 200 } };
    }
    return {
      ...result,
      data: result.data.map(accessibleFromLegacy),
    };
  });
  mockGetSettings.mockResolvedValue({
    data: { settings: {} },
    error: undefined,
    response: { status: 200 },
  });
});

const OTHER_UUID = '99999999-2222-4333-8444-555555555555';

const makePath = (pathId: number): PathData => ({
  pathId,
  saveData: { angNumber: 0, verseId: 0 },
  progress: 1,
  startDate: '1-January-2026',
  completionDate: '',
  pathName: `Path #${pathId}`,
});
const makeDate = (pathid: number): DateData => ({ pathid, dates: [], scrollPosition: 0 });

const serverPath = (uuid: string, over: Partial<SehajPath> = {}): SehajPath => ({
  angNumber: 50,
  verseId: 200,
  scrollPosition: 999,
  startDate: Date.UTC(2026, 0, 1),
  completionDate: null,
  createdAt: Date.UTC(2026, 0, 1),
  updatedAt: 500,
  pathId: uuid,
  name: 'Server Name',
  progress: 3.5,
  readDates: ['2026-01-01'],
  ...over,
});

/** A store holding one path (id 1) that is already on the server. */
const syncedStore = () => {
  const store = makeStore();
  store.dispatch(hydrateEmptySync());
  store.dispatch(addPath({ path: makePath(1), date: makeDate(1) }));
  const uuid = store.getState().sync.meta[1].serverPathId;
  const sent = store.getState().sync.pathOps[1].localUpdatedAt;
  store.dispatch(ackServerPath({ pathId: 1, sentLocalUpdatedAt: sent, serverUpdatedAt: 100 }));
  return { store, uuid };
};

describe('applyServerPath (single response)', () => {
  it('acks and applies the body when nothing changed mid-flight', () => {
    const { store, uuid } = syncedStore();
    const sent = store.getState().sync.meta[1].localUpdatedAt;

    applyServerPath(store, serverPath(uuid), {
      pathId: 1,
      sentLocalUpdatedAt: sent,
      operation: 'update',
    });

    const path = store.getState().paths.paths[0];
    expect(path.pathName).toBe('Server Name');
    expect(path.saveData).toEqual({ angNumber: 50, verseId: 200 });
    expect(store.getState().sync.meta[1].serverUpdatedAt).toBe(500);
    expect(store.getState().paths.dates[0].dates).toEqual([{ date: '1-January-2026' }]);
  });

  it('never overwrites the local scrollPosition', () => {
    const { store, uuid } = syncedStore();
    const sent = store.getState().sync.meta[1].localUpdatedAt;

    applyServerPath(store, serverPath(uuid), {
      pathId: 1,
      sentLocalUpdatedAt: sent,
      operation: 'update',
    });

    expect(store.getState().paths.dates[0].scrollPosition).toBe(0); // not the server's 999
  });

  it('applies ang, verse, and scroll together from a refresh for a clean closed path', () => {
    const { store, uuid } = syncedStore();

    applyServerPath(store, serverPath(uuid, { angNumber: 70, verseId: 12, scrollPosition: 777 }));

    expect(store.getState().paths.paths[0].saveData).toEqual({ angNumber: 70, verseId: 12 });
    expect(store.getState().paths.dates[0].scrollPosition).toBe(777);
  });

  it('keeps a dirty local scroll checkpoint instead of applying a stale refresh', () => {
    const { store, uuid } = syncedStore();
    store.dispatch(setScrollPosition({ pathId: 1, scrollPosition: 444 }));

    applyServerPath(store, serverPath(uuid, { angNumber: 70, verseId: 12, scrollPosition: 777 }));

    expect(store.getState().paths.paths[0].saveData).toEqual({ angNumber: 0, verseId: 0 });
    expect(store.getState().paths.dates[0].scrollPosition).toBe(444);
  });

  it('keeps the server clock but skips the body when a newer local edit landed', () => {
    const { store, uuid } = syncedStore();
    const sent = store.getState().sync.meta[1].localUpdatedAt;
    store.dispatch(renamePath({ pathId: 1, name: 'Local newer' })); // advances localUpdatedAt

    applyServerPath(store, serverPath(uuid), {
      pathId: 1,
      sentLocalUpdatedAt: sent,
      operation: 'update',
    });

    expect(store.getState().paths.paths[0].pathName).toBe('Local newer'); // body skipped
    expect(store.getState().sync.meta[1].serverUpdatedAt).toBe(500); // clock still stored
  });

  it('skips the body of a GET-refresh apply while a local op is pending', () => {
    const { store, uuid } = syncedStore();
    store.dispatch(renamePath({ pathId: 1, name: 'Dirty local' }));

    applyServerPath(store, serverPath(uuid)); // no `sent` → GET/sync style

    expect(store.getState().paths.paths[0].pathName).toBe('Dirty local');
    // The remote clock is deliberately NOT acknowledged without merging its
    // body; the pending PATCH must use the old base and receive a safe 409.
    expect(store.getState().sync.meta[1].serverUpdatedAt).toBe(100);
  });

  it('ignores a refresh response older than the server version already applied', () => {
    const { store, uuid } = syncedStore();
    applyServerPath(store, serverPath(uuid, { name: 'New', updatedAt: 700 }));
    applyServerPath(store, serverPath(uuid, { name: 'Old', updatedAt: 600 }));

    expect(store.getState().paths.paths[0].pathName).toBe('New');
    expect(store.getState().sync.meta[1].serverUpdatedAt).toBe(700);
  });

  it('allocates a new local row for an unknown server path', () => {
    const { store } = syncedStore();

    applyServerPath(store, serverPath(OTHER_UUID, { name: 'From other device' }));

    const allocated = store.getState().paths.paths.find((p) => p.pathName === 'From other device');
    expect(allocated).toBeDefined();
    const meta = store.getState().sync.meta[allocated!.pathId];
    expect(meta.serverPathId).toBe(OTHER_UUID);
    expect(meta.onServer).toBe(true);
  });
});

describe('applySyncResult', () => {
  afterEach(() => setActiveReaderPath(null));
  const result = (over: Partial<SehajPathSyncResult>): SehajPathSyncResult => ({
    paths: [],
    deletedPathIds: [],
    settings: null,
    syncedAt: 777,
    ...over,
  });

  it('stores syncedAt verbatim', () => {
    const { store } = syncedStore();
    applySyncResult(store, result({ syncedAt: 777 }), captureSyncSnapshot(store.getState()));
    expect(store.getState().sync.lastSyncedAt).toBe(777);
  });

  it('applies the merged server body for a returned path whose sent op still matches', () => {
    const { store, uuid } = syncedStore();
    store.dispatch(renamePath({ pathId: 1, name: 'A' })); // pending op we are about to send
    const snapshot = captureSyncSnapshot(store.getState());

    applySyncResult(store, result({ paths: [serverPath(uuid, { name: 'Merged' })] }), snapshot);

    // Server truth is applied (not the stale local 'A'), and the op is cleared.
    expect(store.getState().paths.paths[0].pathName).toBe('Merged');
    expect(store.getState().sync.pathOps[1]).toBeUndefined();
  });

  it('keeps a newer local edit made during the /sync request (skips its body)', () => {
    const { store, uuid } = syncedStore();
    store.dispatch(renamePath({ pathId: 1, name: 'A' }));
    const snapshot = captureSyncSnapshot(store.getState());
    store.dispatch(renamePath({ pathId: 1, name: 'B' })); // edit lands during the request

    applySyncResult(store, result({ paths: [serverPath(uuid, { name: 'Merged' })] }), snapshot);

    expect(store.getState().paths.paths[0].pathName).toBe('B'); // newer local edit preserved
    expect(store.getState().sync.pathOps[1]).toBeDefined(); // its op stays queued
  });

  it('does not reallocate a path deleted while an older bulk sync was in flight', () => {
    const { store, uuid } = syncedStore();
    const snapshot = captureSyncSnapshot(store.getState());
    store.dispatch(removePathAndSyncState({ pathId: 1 }));

    applySyncResult(store, result({ paths: [serverPath(uuid)] }), snapshot);

    expect(store.getState().paths.paths).toHaveLength(0);
    expect(store.getState().sync.meta[1]).toBeUndefined();
  });

  it('removes a server-deleted path that is not locally dirtier', () => {
    const { store, uuid } = syncedStore();
    applySyncResult(
      store,
      result({ deletedPathIds: [uuid] }),
      captureSyncSnapshot(store.getState())
    );
    expect(store.getState().paths.paths.find((p) => p.pathId === 1)).toBeUndefined();
    expect(store.getState().sync.meta[1]).toBeUndefined();
  });

  it('keeps a server-deleted path that has a newer local edit', () => {
    const { store, uuid } = syncedStore();
    const snapshot = captureSyncSnapshot(store.getState());
    store.dispatch(renamePath({ pathId: 1, name: 'edited after delete' }));
    applySyncResult(store, result({ deletedPathIds: [uuid] }), snapshot);
    expect(store.getState().paths.paths.find((p) => p.pathId === 1)).toBeDefined();
  });

  it('removes a path when the sent edit lost to a server tombstone', () => {
    const { store, uuid } = syncedStore();
    store.dispatch(renamePath({ pathId: 1, name: 'stale edit' }));
    const snapshot = captureSyncSnapshot(store.getState());

    applySyncResult(store, result({ deletedPathIds: [uuid] }), snapshot);

    expect(store.getState().paths.paths.find((p) => p.pathId === 1)).toBeUndefined();
    expect(store.getState().sync.pathOps[1]).toBeUndefined();
  });

  it('keeps a server-deleted path that has unsynced scroll progress', () => {
    const { store, uuid } = syncedStore();
    const snapshot = captureSyncSnapshot(store.getState());
    store.dispatch(setScrollPosition({ pathId: 1, scrollPosition: 500 })); // dirty scroll, no op
    applySyncResult(store, result({ deletedPathIds: [uuid] }), snapshot);
    expect(store.getState().paths.paths.find((p) => p.pathId === 1)).toBeDefined();
  });

  it('clears a sent scrollDirty marker on success', () => {
    const { store, uuid } = syncedStore();
    store.dispatch(setScrollPosition({ pathId: 1, scrollPosition: 500 }));
    const snapshot = captureSyncSnapshot(store.getState());
    expect(store.getState().sync.scrollDirty[1]).toBeGreaterThan(0);

    applySyncResult(store, result({ paths: [serverPath(uuid)] }), snapshot);

    expect(store.getState().sync.scrollDirty[1]).toBeUndefined();
  });

  it('leaves the active reader untouched during a bulk conflict reconciliation', () => {
    const { store, uuid } = syncedStore();
    const snapshot = captureSyncSnapshot(store.getState());
    setActiveReaderPath(1);

    applySyncResult(
      store,
      result({ paths: [serverPath(uuid, { name: 'Changed elsewhere', scrollPosition: 999 })] }),
      snapshot
    );

    expect(store.getState().paths.paths[0].pathName).not.toBe('Changed elsewhere');
    expect(store.getState().paths.dates[0].scrollPosition).not.toBe(999);
  });

  it('applies settings only when no local settings edit is pending', () => {
    const { store } = syncedStore();
    const settings = { settings: { larivaar: true }, userId: 'u', updatedAt: 'x' };

    applySyncResult(store, result({ settings }), captureSyncSnapshot(store.getState()));
    expect(store.getState().settings.larivaar).toBe(true);

    // Now with a pending local settings edit, the server value must not clobber it.
    store.dispatch(setLarivaar(false)); // marks settings dirty
    applySyncResult(store, result({ settings }), captureSyncSnapshot(store.getState()));
    expect(store.getState().settings.larivaar).toBe(false);
  });
});

describe('reconcileDeletions', () => {
  it('removes an on-server path absent from the listing, but never a dirty or active one', () => {
    const { store } = syncedStore();
    // Present set does NOT include uuid → candidate for removal. But mark it dirty.
    store.dispatch(renamePath({ pathId: 1, name: 'dirty' }));
    reconcileDeletions(store, new Set<string>());
    expect(store.getState().paths.paths.find((p) => p.pathId === 1)).toBeDefined(); // kept (dirty)

    // Clear the op by acking, then reconcile again → now removable.
    const sent = store.getState().sync.pathOps[1].localUpdatedAt;
    store.dispatch(ackServerPath({ pathId: 1, sentLocalUpdatedAt: sent, serverUpdatedAt: 600 }));
    reconcileDeletions(store, new Set<string>(), 1); // but it's the active reader → kept
    expect(store.getState().paths.paths.find((p) => p.pathId === 1)).toBeDefined();

    reconcileDeletions(store, new Set<string>()); // not active, not dirty → removed
    expect(store.getState().paths.paths.find((p) => p.pathId === 1)).toBeUndefined();
    expect(store.getState().sync.meta[1]).toBeUndefined();
  });
});

describe('refreshPathsFromServer', () => {
  const findAllOk = (paths: SehajPath[]) => ({
    data: paths,
    error: undefined,
    response: { status: 200 },
  });

  /** Signed in with the loaded data associated to the account (no pending ops). */
  const signedInStore = () => {
    const store = makeStore();
    store.dispatch(hydrateEmptySync());
    store.dispatch(setSignedIn({ token: 't', email: 'u@e.com', firstname: 'U', lastname: 'X' }));
    store.dispatch(setAccount('u@e.com'));
    return store;
  };

  const addSyncedPath = (store: ReturnType<typeof signedInStore>, pathId: number) => {
    store.dispatch(addPath({ path: makePath(pathId), date: makeDate(pathId) }));
    const uuid = store.getState().sync.meta[pathId].serverPathId;
    const sent = store.getState().sync.pathOps[pathId].localUpdatedAt;
    store.dispatch(ackServerPath({ pathId, sentLocalUpdatedAt: sent, serverUpdatedAt: 100 }));
    return uuid;
  };

  it('marks an owned path shared when another active member has joined', async () => {
    const store = signedInStore();
    const uuid = addSyncedPath(store, 1);
    mockFindAll.mockResolvedValueOnce(findAllOk([serverPath(uuid)]));
    mockAccessible.mockResolvedValueOnce({
      data: [
        {
          id: 'internal-1',
          pathId: uuid,
          sharing: 'PUBLIC',
          memberCount: 2,
          members: [
            {
              id: 'member-1',
              displayLabel: 'Amrit',
              hasAvatar: true,
              avatarUpdatedAt: '2026-11-07T00:00:00.000Z',
            },
          ],
        },
      ],
    });

    await refreshPathsFromServer(store);

    // Without this flag the sync filter, the dirty-marking guard and the reader
    // gate all sit inert, and a shared path is pushed through the owner-scoped
    // merge that can rewind the group's reading.
    expect(store.getState().sync.meta[1].shared).toBe(true);
    // A previous V2 deployment did not include the owner checkpoint clocks.
    // Its response must not poison persisted metadata with `undefined`/NaN and
    // prevent future foreground pulls.
    expect(Number.isFinite(store.getState().sync.meta[1].serverUpdatedAt)).toBe(true);
    expect(Number.isFinite(store.getState().sync.meta[1].localUpdatedAt)).toBe(true);
    expect(store.getState().memberMetadata.byPathId[1].memberCount).toBe(2);
    expect(store.getState().memberMetadata.byPathId[1].memberPreviews).toEqual([
      {
        id: 'member-1',
        displayLabel: 'Amrit',
        hasAvatar: true,
        avatarUpdatedAt: '2026-11-07T00:00:00.000Z',
      },
    ]);
  });

  it('keeps the canonical shared rename after an owner-scoped response returns stale data', async () => {
    const store = signedInStore();
    const uuid = addSyncedPath(store, 1);
    store.dispatch(setPathShared({ pathId: 1, shared: true, groupId: 'internal-1' }));
    mockFindAll.mockResolvedValueOnce(findAllOk([serverPath(uuid, { name: 'Old shared name' })]));
    mockAccessible.mockResolvedValueOnce({
      data: [
        {
          id: 'internal-1',
          pathId: uuid,
          name: 'New shared name',
          angNumber: 50,
          verseId: 200,
          progress: 3.5,
          startDate: Date.UTC(2026, 0, 1),
          sharing: 'PUBLIC',
          relationship: 'OWNER',
          stateVersion: 2,
          memberCount: 2,
        },
      ],
    });

    await refreshPathsFromServer(store);

    expect(store.getState().paths.paths.find((path) => path.pathId === 1)?.pathName).toBe(
      'New shared name'
    );
  });

  it('repairs a legacy owner row whose sync id was overwritten by its group id', async () => {
    const store = signedInStore();
    const uuid = addSyncedPath(store, 1);
    store.dispatch(setPathShared({ pathId: 1, shared: true, groupId: 'internal-1' }));
    store.dispatch(
      upsertMeta({
        pathId: 1,
        meta: { serverPathId: 'internal-1', startDate: Date.UTC(2026, 0, 1) },
      })
    );
    mockAccessible.mockResolvedValueOnce({
      data: [
        {
          id: 'internal-1',
          pathId: uuid,
          name: 'Path #1',
          angNumber: 50,
          verseId: 200,
          progress: 3.5,
          startDate: Date.UTC(2026, 0, 1),
          sharing: 'PUBLIC',
          relationship: 'OWNER',
          stateVersion: 2,
          memberCount: 2,
        },
      ],
    });

    await refreshPathsFromServer(store);

    expect(store.getState().paths.paths).toHaveLength(1);
    expect(store.getState().sync.meta[1].serverPathId).toBe(uuid);
    expect(store.getState().sync.meta[1].groupId).toBe('internal-1');
  });

  it('applies the canonical shared checkpoint after another device advances it', async () => {
    const store = signedInStore();
    const uuid = addSyncedPath(store, 1);
    mockFindAll.mockResolvedValueOnce(findAllOk([serverPath(uuid, { progress: 3.5 })]));
    mockAccessible.mockResolvedValueOnce({
      data: [
        {
          id: 'internal-1',
          pathId: uuid,
          name: 'Path #1',
          angNumber: 1430,
          verseId: 60403,
          scrollPosition: 640,
          progress: 100,
          completionDate: Date.UTC(2026, 10, 4),
          startDate: Date.UTC(2026, 0, 1),
          sharing: 'PUBLIC',
          relationship: 'OWNER',
          stateVersion: 40,
          memberCount: 2,
        },
      ],
    });

    await refreshPathsFromServer(store);

    const path = store.getState().paths.paths.find((entry) => entry.pathId === 1);
    expect(path?.progress).toBe(100);
    expect(path?.saveData).toEqual({ angNumber: 1430, verseId: 60403 });
    expect(store.getState().paths.dates.find((date) => date.pathid === 1)?.scrollPosition).toBe(
      640
    );
  });

  it('hydrates a shared completion date from the V2 response', async () => {
    const store = signedInStore();
    const uuid = addSyncedPath(store, 1);
    mockFindAll.mockResolvedValueOnce(
      findAllOk([
        serverPath(uuid, {
          completionDate: Date.UTC(2026, 10, 4),
          progress: 100,
        }),
      ])
    );
    mockAccessible.mockResolvedValueOnce({
      data: [
        {
          id: 'internal-1',
          pathId: uuid,
          name: 'Path #1',
          angNumber: 1430,
          verseId: 60403,
          completionDate: Date.UTC(2026, 10, 4),
          progress: 100,
          startDate: Date.UTC(2026, 0, 1),
          sharing: 'PUBLIC',
          relationship: 'OWNER',
          stateVersion: 42,
          memberCount: 2,
        },
      ],
    });

    await refreshPathsFromServer(store);

    expect(store.getState().paths.paths[0].completionDate).toBe('4-November-2026');
  });

  it('keeps a locally saved completion date when an older V2 response omits it', async () => {
    const store = signedInStore();
    const uuid = addSyncedPath(store, 1);
    store.dispatch(
      applyServerPathData({
        pathId: 1,
        pathPatch: { completionDate: '7-November-2026', progress: 100 },
        datePatch: {},
      })
    );
    mockAccessible.mockResolvedValueOnce({
      data: [
        {
          id: 'internal-1',
          pathId: uuid,
          name: 'Path #1',
          angNumber: 1430,
          verseId: 60403,
          progress: 100,
          completionDate: null,
          startDate: Date.UTC(2026, 0, 1),
          sharing: 'PERSONAL',
          relationship: 'OWNER',
          stateVersion: 1,
          memberCount: 0,
        },
      ],
    });

    await refreshPathsFromServer(store);

    expect(store.getState().paths.paths[0].completionDate).toBe('7-November-2026');
  });

  it('drops the local completion date when the path moved back within the last ang', async () => {
    // Progress is 100 on every verse of Ang 1430. Keeping the date on that
    // signal left this device marking the path complete and sending it back.
    const store = signedInStore();
    const uuid = addSyncedPath(store, 1);
    store.dispatch(
      applyServerPathData({
        pathId: 1,
        pathPatch: { completionDate: '7-November-2026', progress: 100 },
        datePatch: {},
      })
    );
    mockAccessible.mockResolvedValueOnce({
      data: [
        {
          id: 'internal-1',
          pathId: uuid,
          name: 'Path #1',
          angNumber: 1430,
          verseId: 60390,
          progress: 100,
          completionDate: null,
          startDate: Date.UTC(2026, 0, 1),
          sharing: 'PERSONAL',
          relationship: 'OWNER',
          stateVersion: 2,
          memberCount: 0,
        },
      ],
    });

    await refreshPathsFromServer(store);

    expect(store.getState().paths.paths[0].completionDate).toBe('');
  });

  it('clears a stale local completion marker when the canonical path is partial', async () => {
    const store = signedInStore();
    const uuid = addSyncedPath(store, 1);
    store.dispatch(
      applyServerPathData({
        pathId: 1,
        pathPatch: { completionDate: '3-November-2026', progress: 100 },
        datePatch: {},
      })
    );
    mockFindAll.mockResolvedValueOnce(findAllOk([serverPath(uuid, { progress: 20.98 })]));
    mockAccessible.mockResolvedValueOnce({
      data: [
        {
          id: 'internal-1',
          pathId: uuid,
          name: 'Path #1',
          angNumber: 300,
          verseId: 12000,
          progress: 20.98,
          startDate: Date.UTC(2026, 0, 1),
          sharing: 'PUBLIC',
          relationship: 'OWNER',
          stateVersion: 41,
          memberCount: 2,
        },
      ],
    });

    await refreshPathsFromServer(store);

    const path = store.getState().paths.paths.find((entry) => entry.pathId === 1);
    expect(path?.progress).toBe(20.98);
    expect(path?.completionDate).toBe('');
  });

  it('does not let an older path-scoped accessibility response revert a newer rename', async () => {
    const store = signedInStore();
    const uuid = addSyncedPath(store, 1);
    let resolveOldAccessible: (value: { data: unknown[] }) => void = () => undefined;
    mockAccessible
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOldAccessible = resolve;
          })
      )
      .mockResolvedValueOnce({
        data: [
          {
            id: 'internal-1',
            pathId: uuid,
            name: 'New shared name',
            angNumber: 50,
            verseId: 200,
            progress: 3.5,
            startDate: Date.UTC(2026, 0, 1),
            sharing: 'PUBLIC',
            relationship: 'OWNER',
            stateVersion: 2,
            memberCount: 2,
          },
        ],
      });
    mockFindAll.mockResolvedValueOnce(findAllOk([serverPath(uuid, { name: 'Old shared name' })]));

    const oldRequest = ensureAccessiblePath(store, 'internal-1', 1);
    await refreshPathsFromServer(store);
    resolveOldAccessible({
      data: [
        {
          id: 'internal-1',
          pathId: uuid,
          name: 'Old shared name',
          angNumber: 50,
          verseId: 200,
          progress: 3.5,
          startDate: Date.UTC(2026, 0, 1),
          sharing: 'PUBLIC',
          relationship: 'OWNER',
          stateVersion: 1,
          memberCount: 2,
        },
      ],
    });
    await oldRequest;

    expect(store.getState().paths.paths.find((path) => path.pathId === 1)?.pathName).toBe(
      'New shared name'
    );
  });

  it('does not apply a path-scoped response after the account changes', async () => {
    const store = signedInStore();
    const uuid = addSyncedPath(store, 1);
    let resolveAccessible: (value: { data: unknown[] }) => void = () => undefined;
    mockAccessible.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveAccessible = resolve;
        })
    );

    const request = ensureAccessiblePath(store, 'internal-1', 1);
    store.dispatch(
      setSignedIn({ token: 'b-token', email: 'b@e.com', firstname: 'B', lastname: 'X' })
    );
    store.dispatch(setAccount('b@e.com'));
    resolveAccessible({
      data: [
        {
          id: 'internal-1',
          pathId: uuid,
          name: 'Account A path',
          angNumber: 50,
          verseId: 200,
          progress: 3.5,
          startDate: Date.UTC(2026, 0, 1),
          sharing: 'PUBLIC',
          relationship: 'OWNER',
          stateVersion: 1,
          memberCount: 2,
        },
      ],
    });

    await expect(request).resolves.toBeNull();
    expect(store.getState().memberMetadata.byPathId).toEqual({});
    expect(store.getState().sync.meta[1]?.shared).not.toBe(true);
  });

  const ownerRow = (uuid: string, over: Record<string, unknown> = {}) => ({
    id: 'internal-1',
    pathId: uuid,
    name: 'Path #1',
    angNumber: 50,
    verseId: 200,
    progress: 3.5,
    scrollPosition: 10,
    readDates: [] as string[],
    startDate: Date.UTC(2026, 0, 1),
    sharing: 'PERSONAL',
    relationship: 'OWNER',
    stateVersion: 1,
    memberCount: 1,
    ...over,
  });

  it("leaves a personal path's body to the full refresh, so an unsent read day is kept", async () => {
    // Continue refreshes every path with a group id, and V2 gives every owned
    // path one. This write is not guarded against unsent local work: reopening
    // the card before the push landed replaced today's read day with the
    // server's older list.
    const store = signedInStore();
    const uuid = addSyncedPath(store, 1);
    store.dispatch(
      applyServerPathData({
        pathId: 1,
        pathPatch: { saveData: { angNumber: 60, verseId: 300 } },
        datePatch: { dates: [{ date: '9-December-2026' }] },
      })
    );
    mockAccessible.mockResolvedValueOnce({ data: [ownerRow(uuid)] });

    await ensureAccessiblePath(store, 'internal-1', 1);

    expect(store.getState().paths.dates.find((d) => d.pathid === 1)?.dates).toEqual([
      { date: '9-December-2026' },
    ]);
    expect(store.getState().paths.paths.find((p) => p.pathId === 1)?.saveData).toEqual({
      angNumber: 60,
      verseId: 300,
    });
  });

  it('does not write over a shared path that still has unsent local work', async () => {
    const store = signedInStore();
    // Added but not acknowledged: its create is still waiting to be pushed.
    store.dispatch(addPath({ path: makePath(1), date: makeDate(1) }));
    const uuid = store.getState().sync.meta[1].serverPathId as string;
    mockAccessible.mockResolvedValueOnce({
      data: [ownerRow(uuid, { sharing: 'PUBLIC', memberCount: 2, angNumber: 900, verseId: 5 })],
    });

    await ensureAccessiblePath(store, 'internal-1', 1);

    expect(store.getState().paths.paths.find((p) => p.pathId === 1)?.saveData).toEqual({
      angNumber: 0,
      verseId: 0,
    });
  });

  it("still applies a shared path's position from the group", async () => {
    const store = signedInStore();
    const uuid = addSyncedPath(store, 1);
    mockAccessible.mockResolvedValueOnce({
      data: [ownerRow(uuid, { sharing: 'PUBLIC', memberCount: 2, angNumber: 900, verseId: 5 })],
    });

    await ensureAccessiblePath(store, 'internal-1', 1);

    expect(store.getState().paths.paths.find((p) => p.pathId === 1)?.saveData).toEqual({
      angNumber: 900,
      verseId: 5,
    });
  });

  it("drops a joined path's completion date when the group moved back within Ang 1430", async () => {
    // An older API leaves completionDate out. Progress is 100 on every verse
    // of the last ang, so it could not tell the path was no longer complete.
    const store = signedInStore();
    const joinedRow = (over: Record<string, unknown>) => ({
      id: 'group-joined',
      pathId: 'srv-joined',
      name: 'Joined path',
      progress: 100,
      startDate: Date.UTC(2026, 0, 1),
      sharing: 'PUBLIC',
      relationship: 'MEMBER',
      memberCount: 2,
      ...over,
    });
    mockAccessible.mockResolvedValueOnce({
      data: [joinedRow({ angNumber: 1430, verseId: 60403, stateVersion: 1 })],
    });
    const localId = (await ensureAccessiblePath(store, 'group-joined')) as number;
    store.dispatch(
      applyServerPathData({
        pathId: localId,
        pathPatch: { completionDate: '7-November-2026' },
        datePatch: {},
      })
    );
    mockFindAll.mockResolvedValueOnce(findAllOk([]));
    mockAccessible.mockResolvedValueOnce({
      data: [joinedRow({ angNumber: 1430, verseId: 60390, stateVersion: 2 })],
    });

    await refreshPathsFromServer(store);

    expect(store.getState().paths.paths.find((p) => p.pathId === localId)?.completionDate).toBe('');
  });

  it('keeps a link-only path personal until somebody else joins', async () => {
    const store = signedInStore();
    const uuid = addSyncedPath(store, 1);
    mockFindAll.mockResolvedValueOnce(findAllOk([serverPath(uuid)]));
    mockAccessible.mockResolvedValueOnce({
      data: [{ id: 'internal-1', pathId: uuid, sharing: 'PUBLIC', memberCount: 1 }],
    });

    await refreshPathsFromServer(store);

    expect(store.getState().sync.meta[1].shared).toBe(false);
  });

  it('allocates a joined path without treating it as an owned path', async () => {
    const store = signedInStore();
    // `pathId` is null for a path the caller joined rather than owns.
    mockAccessible.mockResolvedValueOnce({
      data: [
        {
          id: 'internal-9',
          pathId: null,
          name: 'Joined path',
          angNumber: 25,
          verseId: 100,
          scrollPosition: 0,
          progress: 2,
          completionDate: null,
          readDates: ['2026-11-06', '2026-11-07'],
          startDate: Date.UTC(2026, 0, 1),
          createdAt: Date.UTC(2026, 0, 1),
          updatedAt: Date.UTC(2026, 0, 1),
          sharing: 'PUBLIC',
          relationship: 'MEMBER',
          stateVersion: 1,
          memberCount: 2,
        },
      ],
    });

    await refreshPathsFromServer(store);

    const joinedEntry = Object.entries(store.getState().sync.meta).find(
      ([, meta]) => meta.groupId === 'internal-9'
    );
    const joinedMeta = joinedEntry?.[1];
    expect(joinedMeta?.shared).toBe(true);
    expect(joinedMeta?.serverPathId).toBe('internal-9');
    expect(
      store.getState().paths.dates.find((entry) => entry.pathid === Number(joinedEntry?.[0]))?.dates
    ).toEqual([{ date: '6-November-2026' }, { date: '7-November-2026' }]);
  });

  it('keeps the canonical group start date when allocating a joined path', async () => {
    const store = signedInStore();
    const canonicalStartDate = Date.UTC(2026, 0, 2);
    mockFindAll.mockResolvedValueOnce(findAllOk([]));
    mockAccessible.mockResolvedValueOnce({
      data: [
        {
          id: 'internal-9',
          pathId: null,
          name: 'Shared path',
          angNumber: 25,
          verseId: 100,
          scrollPosition: 420,
          progress: 2,
          completionDate: null,
          startDate: canonicalStartDate,
          sharing: 'PUBLIC',
          relationship: 'MEMBER',
          stateVersion: 1,
          memberCount: 2,
        },
      ],
    });

    await refreshPathsFromServer(store);

    const joinedMeta = Object.values(store.getState().sync.meta).find(
      (meta) => meta.groupId === 'internal-9'
    );
    expect(joinedMeta?.startDate).toBe(canonicalStartDate);
    const joinedPathId = Number(
      Object.entries(store.getState().sync.meta).find(
        ([, meta]) => meta.groupId === 'internal-9'
      )?.[0]
    );
    expect(
      store.getState().paths.dates.find((date) => date.pathid === joinedPathId)?.scrollPosition
    ).toBe(420);
  });

  it('hydrates the completion date when allocating a joined path', async () => {
    const store = signedInStore();
    mockFindAll.mockResolvedValueOnce(findAllOk([]));
    mockAccessible.mockResolvedValueOnce({
      data: [
        {
          id: 'internal-9',
          pathId: null,
          name: 'Shared path',
          angNumber: 1430,
          verseId: 60403,
          scrollPosition: 640,
          progress: 100,
          completionDate: Date.UTC(2026, 10, 4),
          startDate: Date.UTC(2026, 0, 2),
          sharing: 'PUBLIC',
          relationship: 'MEMBER',
          stateVersion: 2,
          memberCount: 2,
        },
      ],
    });

    await refreshPathsFromServer(store);

    const joinedPathId = Number(
      Object.entries(store.getState().sync.meta).find(
        ([, meta]) => meta.groupId === 'internal-9'
      )?.[0]
    );
    expect(
      store.getState().paths.paths.find((path) => path.pathId === joinedPathId)?.completionDate
    ).toBe('4-November-2026');
    expect(
      store.getState().paths.dates.find((date) => date.pathid === joinedPathId)?.scrollPosition
    ).toBe(640);
  });

  it('reports a refresh failure when the required V2 path listing fails', async () => {
    const store = signedInStore();
    mockFindAll.mockResolvedValueOnce(
      findAllOk([serverPath(OTHER_UUID, { name: 'Other device' })])
    );
    mockAccessible.mockRejectedValueOnce(new Error('network'));

    expect(await refreshPathsFromServer(store)).toBe(false);
    expect(store.getState().sync.lastError).toBe('network');
  });

  it('allocates a path created on another device', async () => {
    const store = signedInStore();
    mockFindAll.mockResolvedValueOnce(
      findAllOk([serverPath(OTHER_UUID, { name: 'Other device' })])
    );

    expect(await refreshPathsFromServer(store)).toBe(true);
    expect(store.getState().paths.paths.find((p) => p.pathName === 'Other device')).toBeDefined();
  });

  it('removes a local on-server path the server no longer returns', async () => {
    const store = signedInStore();
    addSyncedPath(store, 1);
    mockFindAll.mockResolvedValueOnce(findAllOk([])); // path 1 deleted on another device

    expect(await refreshPathsFromServer(store)).toBe(true);
    expect(store.getState().paths.paths.find((p) => p.pathId === 1)).toBeUndefined();
    expect(store.getState().sync.meta[1]).toBeUndefined();
  });

  it('removes an owner shared path when accessible no longer returns its group', async () => {
    const store = signedInStore();
    const groupId = addSyncedPath(store, 1);
    store.dispatch(setPathShared({ pathId: 1, shared: true, groupId }));
    mockFindAll.mockResolvedValueOnce(findAllOk([]));
    mockAccessible.mockResolvedValueOnce({ data: [] });

    expect(await refreshPathsFromServer(store)).toBe(true);
    expect(store.getState().paths.paths.find((p) => p.pathId === 1)).toBeUndefined();
    expect(store.getState().sync.meta[1]).toBeUndefined();
  });

  it('keeps an owner shared path when the required V2 listing fails', async () => {
    const store = signedInStore();
    addSyncedPath(store, 1);
    // Owner rows have two different identities: the client path UUID and the
    // server group's primary key. A joined view is the only case where these
    // values are intentionally equal.
    store.dispatch(setPathShared({ pathId: 1, shared: true, groupId: 'group-1' }));
    mockFindAll.mockResolvedValueOnce(findAllOk([]));
    mockAccessible.mockRejectedValueOnce(new Error('temporary network failure'));

    expect(await refreshPathsFromServer(store)).toBe(false);
    expect(store.getState().sync.meta[1]).toBeDefined();
  });

  it('does not apply server changes to the active reader path', async () => {
    const store = signedInStore();
    const uuid = addSyncedPath(store, 1); // local path 1: name 'Path #1', progress 1
    const canonicalStartDate = Date.UTC(2025, 11, 24);
    mockFindAll.mockResolvedValueOnce(
      findAllOk([serverPath(uuid, { name: 'Changed on server', progress: 88 })])
    );
    mockAccessible.mockResolvedValueOnce({
      data: [
        {
          id: 'internal-1',
          pathId: uuid,
          name: 'Changed on server',
          angNumber: 50,
          verseId: 200,
          progress: 88,
          startDate: canonicalStartDate,
          sharing: 'PUBLIC',
          relationship: 'OWNER',
          stateVersion: 2,
          memberCount: 2,
        },
      ],
    });

    expect(await refreshPathsFromServer(store, 1)).toBe(true); // path 1 is the active reader
    const path = store.getState().paths.paths.find((p) => p.pathId === 1)!;
    expect(path.pathName).toBe('Path #1'); // untouched
    expect(path.progress).toBe(1);
    // Safe metadata still refreshes, so the reader and followers calculate
    // the same path age without moving the reader's live position.
    expect(store.getState().sync.meta[1].startDate).toBe(canonicalStartDate);
  });

  it('skips (no network call) while a local path op is pending', async () => {
    const store = signedInStore();
    store.dispatch(addPath({ path: makePath(1), date: makeDate(1) })); // pending create op

    expect(await refreshPathsFromServer(store)).toBe(false);
    expect(mockFindAll).not.toHaveBeenCalled();
  });

  it('skips when the loaded data is not associated with the signed-in account', async () => {
    const store = makeStore();
    store.dispatch(hydrateEmptySync());
    store.dispatch(setSignedIn({ token: 't', email: 'u@e.com', firstname: 'U', lastname: 'X' }));
    // no setAccount → sync.account stays null

    expect(await refreshPathsFromServer(store)).toBe(false);
    expect(mockFindAll).not.toHaveBeenCalled();
  });

  it('pulls settings changed on another device when there is no local settings edit', async () => {
    const store = signedInStore();
    mockFindAll.mockResolvedValueOnce(findAllOk([]));
    mockGetSettings.mockResolvedValueOnce({
      data: { settings: { larivaar: true } },
      error: undefined,
      response: { status: 200 },
    });

    await refreshPathsFromServer(store);

    expect(store.getState().settings.larivaar).toBe(true);
  });

  it('keeps a local settings edit instead of overwriting it with a refresh', async () => {
    const store = signedInStore();
    store.dispatch(setLarivaar(true));
    store.dispatch(markSettingsDirty({ at: Date.now() }));
    mockFindAll.mockResolvedValueOnce(findAllOk([]));
    mockGetSettings.mockResolvedValueOnce({
      data: { settings: { larivaar: false } },
      error: undefined,
      response: { status: 200 },
    });

    await refreshPathsFromServer(store);

    expect(store.getState().settings.larivaar).toBe(true);
  });

  it('seeds the server with the device settings when it has none (settings 404)', async () => {
    const store = signedInStore();
    mockFindAll.mockResolvedValueOnce(findAllOk([]));
    mockGetSettings.mockResolvedValueOnce({
      data: undefined,
      error: { message: 'not found' },
      response: { status: 404 },
    });
    // Nothing pending — the user never changed a setting this session.
    expect(store.getState().sync.pendingSettingsUpdatedAt).toBeNull();

    // A 404 is not a failure; the refresh still succeeds.
    expect(await refreshPathsFromServer(store)).toBe(true);

    // The device's current settings are now queued to upload (PUT /settings),
    // so the next login restores them instead of defaults.
    expect(store.getState().sync.pendingSettingsUpdatedAt).not.toBeNull();
  });

  it('does not re-stamp settings on a 404 when a local edit is already pending', async () => {
    const store = signedInStore();
    store.dispatch(setLarivaar(true));
    store.dispatch(markSettingsDirty({ at: 1000 }));
    const pendingBefore = store.getState().sync.pendingSettingsUpdatedAt;
    mockFindAll.mockResolvedValueOnce(findAllOk([]));
    mockGetSettings.mockResolvedValueOnce({
      data: undefined,
      error: { message: 'not found' },
      response: { status: 404 },
    });

    await refreshPathsFromServer(store);

    // The already-pending edit is left as-is; the outbox will push it.
    expect(store.getState().sync.pendingSettingsUpdatedAt).toBe(pendingBefore);
  });

  it('does not report a refresh as successful when settings failed to load', async () => {
    const store = signedInStore();
    mockFindAll.mockResolvedValueOnce(findAllOk([]));
    mockGetSettings.mockResolvedValueOnce({
      data: undefined,
      error: { message: 'server error' },
      response: { status: 500 },
    });

    expect(await refreshPathsFromServer(store)).toBe(false);
    expect(store.getState().sync.status).toBe('error');
    expect(store.getState().sync.lastError).toBe('network');
  });

  it('clears an earlier refresh error after a later successful pull', async () => {
    const store = signedInStore();
    mockFindAll.mockResolvedValueOnce({
      data: undefined,
      error: { message: 'server error' },
      response: { status: 500 },
    });
    expect(await refreshPathsFromServer(store)).toBe(false);

    mockFindAll.mockResolvedValueOnce(findAllOk([]));
    expect(await refreshPathsFromServer(store)).toBe(true);
    expect(store.getState().sync.status).toBe('idle');
    expect(store.getState().sync.lastError).toBeNull();
  });

  it('signs out and clears a token rejected by a background refresh', async () => {
    const store = signedInStore();
    mockFindAll.mockResolvedValueOnce({
      data: undefined,
      error: { message: 'expired' },
      response: { status: 401 },
    });

    expect(await refreshPathsFromServer(store)).toBe(false);
    expect(store.getState().auth.status).toBe('signedOut');
    expect(mockClearToken).toHaveBeenCalledTimes(1);
  });

  it('drops a stale account response after the user changes account', async () => {
    const store = signedInStore();
    let resolvePaths: (value: ReturnType<typeof findAllOk>) => void = () => undefined;
    mockFindAll.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePaths = resolve;
        })
    );
    const refresh = refreshPathsFromServer(store);
    store.dispatch(
      setSignedIn({ token: 'new-token', email: 'b@e.com', firstname: 'B', lastname: 'Y' })
    );
    store.dispatch(setAccount('b@e.com'));
    resolvePaths(findAllOk([serverPath(OTHER_UUID, { name: 'A private path' })]));

    expect(await refresh).toBe(false);
    expect(store.getState().paths.paths).toEqual([]);
  });

  it('treats 304 Not Modified as a successful refresh, not a failure', async () => {
    // Device report: "unable to sync" after an account switch, cleared by a
    // manual Sync. The server had answered 304 (Express adds ETags by default),
    // axios counts only 2xx as success, and the client called it a network
    // failure for a refresh that had worked.
    const store = signedInStore();
    mockFindAll.mockResolvedValueOnce({
      data: undefined,
      error: { message: 'Not Modified' },
      response: { status: 304 },
    });

    expect(await refreshPathsFromServer(store)).toBe(true);
    expect(store.getState().sync.lastError).toBeNull();
    expect(store.getState().sync.status).not.toBe('error');
  });

  it('always clears the pulling flag, so the status notice cannot spin forever', async () => {
    // Device report: an infinite "Syncing…" with no error, while the data had in
    // fact reached the server. `pulling` had been left set, so the notice was
    // waiting on a download that had already finished.
    const store = signedInStore();

    await refreshPathsFromServer(store);
    expect(store.getState().sync.pulling).toBe(false);

    // Also on the failure path — a stuck spinner is worse than a wrong result.
    mockFindAll.mockResolvedValueOnce({
      data: undefined,
      error: { message: 'boom' },
      response: { status: 500 },
    });
    await refreshPathsFromServer(store);
    expect(store.getState().sync.pulling).toBe(false);
  });

  it('coalesces overlapping refresh calls into one request', async () => {
    const store = signedInStore();
    let resolvePaths: (value: ReturnType<typeof findAllOk>) => void = () => undefined;
    mockFindAll.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePaths = resolve;
        })
    );

    const first = refreshPathsFromServer(store);
    const second = refreshPathsFromServer(store);
    expect(mockFindAll).toHaveBeenCalledTimes(1);

    resolvePaths(findAllOk([]));
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
  });

  it('refreshes again when Home joins a request that was guarded for an open reader', async () => {
    const store = signedInStore();
    const uuid = addSyncedPath(store, 1);
    let resolvePaths: (value: ReturnType<typeof findAllOk>) => void = () => undefined;
    mockFindAll.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePaths = resolve;
        })
    );
    mockFindAll.mockResolvedValueOnce(
      findAllOk([serverPath(uuid, { name: 'Changed on another device', progress: 88 })])
    );

    const readerRefresh = refreshPathsFromServer(store, 1);
    const homeRefresh = refreshPathsFromServer(store);

    resolvePaths(
      findAllOk([serverPath(uuid, { name: 'Changed on another device', progress: 88 })])
    );
    await expect(readerRefresh).resolves.toBe(true);
    await expect(homeRefresh).resolves.toBe(true);

    expect(mockFindAll).toHaveBeenCalledTimes(2);
    expect(store.getState().paths.paths.find((path) => path.pathId === 1)?.pathName).toBe(
      'Changed on another device'
    );
  });

  it('does not delete a path acknowledged while an older listing was in flight', async () => {
    const store = signedInStore();
    const uuid = addSyncedPath(store, 1);
    let resolvePaths: (value: ReturnType<typeof findAllOk>) => void = () => undefined;
    mockFindAll.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePaths = resolve;
        })
    );

    const refresh = refreshPathsFromServer(store);
    store.dispatch(renamePath({ pathId: 1, name: 'saved during GET' }));
    const sent = store.getState().sync.pathOps[1].localUpdatedAt;
    store.dispatch(ackServerPath({ pathId: 1, sentLocalUpdatedAt: sent, serverUpdatedAt: 700 }));
    resolvePaths(findAllOk([])); // old listing predates the acknowledged update

    await refresh;
    expect(store.getState().paths.paths.find((path) => path.pathId === 1)).toBeDefined();
    expect(store.getState().sync.meta[1].serverPathId).toBe(uuid);
  });

  it('does not reallocate a path deleted while an older listing was in flight', async () => {
    const store = signedInStore();
    const uuid = addSyncedPath(store, 1);
    let resolvePaths: (value: ReturnType<typeof findAllOk>) => void = () => undefined;
    mockFindAll.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePaths = resolve;
        })
    );

    const refresh = refreshPathsFromServer(store);
    store.dispatch(removePathAndSyncState({ pathId: 1 }));
    resolvePaths(findAllOk([serverPath(uuid)])); // response began before DELETE committed

    await refresh;
    expect(store.getState().paths.paths).toHaveLength(0);
    expect(store.getState().sync.meta[1]).toBeUndefined();
  });

  it('does not reallocate a deleted invite-only owner from a stale accessible response', async () => {
    const store = signedInStore();
    const uuid = addSyncedPath(store, 1);
    let resolveAccessible: (value: { data: unknown[] }) => void = () => undefined;
    mockFindAll.mockResolvedValueOnce(findAllOk([]));
    mockAccessible.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveAccessible = resolve;
        })
    );

    const refresh = refreshPathsFromServer(store);
    store.dispatch(removePathAndSyncState({ pathId: 1 }));
    resolveAccessible({
      data: [
        {
          id: 'group-1',
          pathId: uuid,
          name: 'Deleted path',
          angNumber: 0,
          verseId: 0,
          progress: 0,
          startDate: Date.UTC(2026, 0, 1),
          memberCount: 1,
        },
      ],
    });

    await refresh;
    expect(store.getState().paths.paths).toHaveLength(0);
    expect(store.getState().sync.meta[1]).toBeUndefined();
  });

  it("does not reallocate a deleted path from Continue's stale accessibility check", async () => {
    const store = signedInStore();
    const uuid = addSyncedPath(store, 1);
    let resolveAccessible: (value: { data: Array<Record<string, unknown>> }) => void = () =>
      undefined;
    mockAccessible.mockImplementationOnce(
      () =>
        new Promise<{ data: Array<Record<string, unknown>> }>((resolve) => {
          resolveAccessible = resolve;
        })
    );

    // This is the persisted-v3/link-only shape: Continue has the group route
    // id but the local record has not yet stored its groupId.
    const ensured = ensureAccessiblePath(store, 'group-1', 1);
    store.dispatch(removePathAndSyncState({ pathId: 1 }));
    resolveAccessible({
      data: [
        {
          id: 'group-1',
          pathId: uuid,
          name: 'Deleted path',
          angNumber: 0,
          verseId: 0,
          progress: 0,
          startDate: Date.UTC(2026, 0, 1),
          memberCount: 1,
        },
      ],
    });

    await expect(ensured).resolves.toBeNull();
    expect(store.getState().paths.paths).toHaveLength(0);
  });

  it('does not remove a path joined while a refresh was in flight', async () => {
    // Opening an invite link from outside the app brings the app to the
    // foreground, which starts a refresh; the join then lands before that
    // refresh's answer does. The answer was taken before the join, so it cannot
    // list the new group, and must not be read as "the group was deleted".
    const store = signedInStore();
    let releasePaths: (value: unknown) => void = () => undefined;
    mockFindAll.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releasePaths = resolve;
        })
    );
    mockAccessible.mockResolvedValueOnce({ data: [] }); // the refresh's list, from before the join
    const refresh = refreshPathsFromServer(store);

    mockAccessible.mockResolvedValueOnce({
      data: [
        {
          id: 'group-joined',
          pathId: 'srv-joined',
          name: 'Joined path',
          angNumber: 10,
          verseId: 100,
          progress: 1,
          startDate: Date.UTC(2026, 0, 1),
          sharing: 'PUBLIC',
          relationship: 'MEMBER',
          stateVersion: 1,
          memberCount: 2,
        },
      ],
    });
    const localId = await ensureAccessiblePath(store, 'group-joined');
    expect(store.getState().paths.paths.some((path) => path.pathId === localId)).toBe(true);

    releasePaths(findAllOk([]));
    await refresh;

    expect(store.getState().paths.paths.some((path) => path.pathId === localId)).toBe(true);
    expect(store.getState().sync.meta[localId as number]?.groupId).toBe('group-joined');
  });

  it('does not apply old settings after a newer local setting was acknowledged', async () => {
    const store = signedInStore();
    let resolvePaths: (value: ReturnType<typeof findAllOk>) => void = () => undefined;
    let resolveSettings: (value: unknown) => void = () => undefined;
    mockFindAll.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePaths = resolve;
        })
    );
    mockGetSettings.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSettings = resolve;
        })
    );

    const refresh = refreshPathsFromServer(store);
    store.dispatch(setLarivaar(true));
    const revision = store.getState().sync.pendingSettingsUpdatedAt!;
    store.dispatch(clearSettingsIfUnchanged(revision)); // simulate successful PUT
    resolvePaths(findAllOk([]));
    resolveSettings({
      data: { settings: { larivaar: false } },
      error: undefined,
      response: { status: 200 },
    });

    await refresh;
    expect(store.getState().settings.larivaar).toBe(true);
  });
});
