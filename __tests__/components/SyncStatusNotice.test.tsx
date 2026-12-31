import React from 'react';
import { Provider } from 'react-redux';
import { Text } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { SyncStatusNotice } from '../../components/SyncStatusNotice';
import { makeStore } from '../../store';
import { setSignedIn, setSignedOut, setSigningIn } from '../../store/slices/authSlice';
import { setOnline } from '../../store/slices/networkSlice';
import {
  requestSyncConfirmation,
  setAccount,
  setSyncError,
  setSyncStatus,
} from '../../store/slices/syncSlice';

jest.mock('../../api/config', () => ({ isApiConfigured: () => true }));
jest.mock('../../icons', () => ({
  OfflineCloudIcon: () => null,
  SyncedCheckIcon: () => null,
}));

describe('SyncStatusNotice', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('shows the offline notice, then brings the sync error back on reconnect', async () => {
    const store = makeStore();
    store.dispatch(
      setSignedIn({ token: 'token', email: 'u@e.com', firstname: 'U', lastname: 'E' })
    );
    store.dispatch(setSyncError('network'));

    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(
        <Provider store={store}>
          <SyncStatusNotice />
        </Provider>
      );
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(250); // wait for the status-settle transition
    });

    await act(async () => {
      store.dispatch(setOnline(false));
    });
    expect(
      renderer.root
        .findAllByType(Text)
        .some((node) => node.props.children === 'No internet connection')
    ).toBe(true);

    await act(async () => {
      await jest.advanceTimersByTimeAsync(10_000); // longer than the normal four-second error timeout
    });
    await act(async () => {
      store.dispatch(setOnline(true));
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(250); // wait for the restored error phase to settle
    });

    expect(renderer.root.findAllByType(Text).map((node) => node.props.children)).toContain(
      'Unable to reach the sync server. Your progress is safe on this device.'
    );
  });

  it('shows "No internet connection" briefly when the connection drops', async () => {
    const store = makeStore();
    store.dispatch(
      setSignedIn({ token: 'token', email: 'u@e.com', firstname: 'U', lastname: 'E' })
    );
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(
        <Provider store={store}>
          <SyncStatusNotice />
        </Provider>
      );
    });
    const texts = () => renderer.root.findAllByType(Text).map((node) => node.props.children);

    await act(async () => {
      store.dispatch(setOnline(false));
    });
    expect(texts()).toEqual(['No internet connection', 'Sync paused']);

    // Reading works offline, so it gets out of the way after a few seconds.
    await act(async () => {
      await jest.advanceTimersByTimeAsync(3500);
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(500); // the fade-out
    });
    expect(texts()).toEqual([]);

    // Coming back is silent.
    await act(async () => {
      store.dispatch(setOnline(true));
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1000);
    });
    expect(texts()).toEqual([]);
  });

  it('keeps background syncing and successful completion silent', async () => {
    const store = makeStore();
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(
        <Provider store={store}>
          <SyncStatusNotice />
        </Provider>
      );
      store.dispatch(setSyncStatus('flushing'));
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1000);
    });
    expect(renderer.root.findAllByType(Text)).toHaveLength(0);
    await act(async () => {
      store.dispatch(setSyncStatus('idle'));
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1000);
    });
    expect(renderer.root.findAllByType(Text)).toHaveLength(0);
    await act(async () => {
      renderer.unmount();
    });
  });

  it('shows a background failure only after the final retry', async () => {
    const store = makeStore();
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(
        <Provider store={store}>
          <SyncStatusNotice />
        </Provider>
      );
      store.dispatch(setSyncError('network', false));
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1000);
    });
    expect(renderer.root.findAllByType(Text)).toHaveLength(0);
    await act(async () => {
      store.dispatch(setSyncError('network', true));
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1000);
    });
    expect(renderer.root.findAllByType(Text).map((node) => node.props.children)).toContain(
      'Unable to reach the sync server. Your progress is safe on this device.'
    );
    await act(async () => {
      renderer.unmount();
    });
  });

  it('reports a manual sync failure even while automatic retries remain', async () => {
    const store = makeStore();
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(
        <Provider store={store}>
          <SyncStatusNotice />
        </Provider>
      );
      store.dispatch(requestSyncConfirmation());
      store.dispatch(setSyncStatus('flushing'));
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(500);
    });
    await act(async () => {
      store.dispatch(setSyncError('network', false));
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(500);
    });
    expect(renderer.root.findAllByType(Text).map((node) => node.props.children)).toContain(
      'Unable to reach the sync server. Your progress is safe on this device.'
    );
    await act(async () => {
      renderer.unmount();
    });
  });

  it('shows Syncing and Synced for an explicitly requested sync', async () => {
    const store = makeStore();
    store.dispatch(
      setSignedIn({ token: 'token', email: 'u@e.com', firstname: 'U', lastname: 'E' })
    );
    store.dispatch(setAccount('u@e.com'));
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(
        <Provider store={store}>
          <SyncStatusNotice />
        </Provider>
      );
      store.dispatch(requestSyncConfirmation());
      store.dispatch(setSyncStatus('flushing'));
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(500);
    });
    expect(renderer.root.findAllByType(Text).map((node) => node.props.children)).toContain(
      'Syncing your progress…'
    );
    await act(async () => {
      store.dispatch(setSyncStatus('idle'));
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(500);
    });
    expect(renderer.root.findAllByType(Text).map((node) => node.props.children)).toContain(
      'Synced'
    );
    await act(async () => {
      renderer.unmount();
    });
  });

  it('keeps automatic sign-in sync silent', async () => {
    const store = makeStore();
    store.dispatch(
      setSignedIn({ token: 'token', email: 'u@e.com', firstname: 'U', lastname: 'E' })
    );
    store.dispatch(setSigningIn(true));

    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(
        <Provider store={store}>
          <SyncStatusNotice />
        </Provider>
      );
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1);
    });
    expect(
      renderer.root.findAllByType(Text).some((node) => node.props.children === 'Signing you in…')
    ).toBe(false);

    await act(async () => {
      store.dispatch(setSignedOut());
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(250);
    });
    expect(
      renderer.root.findAllByType(Text).some((node) => node.props.children === 'Signing you in…')
    ).toBe(false);
  });
});
