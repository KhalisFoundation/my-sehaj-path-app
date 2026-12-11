import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { AppState, type AppStateStatus } from 'react-native';
import { useLiveReading, type LiveReadingRole } from '../../hooks/useLiveReading';
import type { LivePosition } from '../../store/liveSession';
import { connectLive } from '../../store/liveSession';

jest.mock('../../store/liveSession', () => ({ connectLive: jest.fn() }));

const connectLiveMock = connectLive as jest.MockedFunction<typeof connectLive>;

let handle: {
  close: jest.Mock;
  sendPosition: jest.Mock;
  sendSettings: jest.Mock;
  sendPresence: jest.Mock;
};
let listeners: Parameters<typeof connectLive>[0];

/** The reader name the hook last returned, for assertions. */
let latestReaderLabel: string | null = null;
/** The presence reporters the hook last returned. */
let presence: { reportAway: () => void; reportBack: () => void } | null = null;

const Probe = ({
  live,
  pathAng,
  centerVerseId,
  offset,
  onRemotePosition,
  onSettings,
  settings,
}: {
  live: LiveReadingRole | undefined;
  pathAng: number;
  centerVerseId: number;
  offset: number;
  onRemotePosition: (position: LivePosition) => void;
  onSettings?: (s: { larivaar?: boolean; fontSizeIndex?: number }) => void;
  settings?: {
    larivaar: boolean;
    paragraphMode: boolean;
    vishraam: boolean;
    fontSizeIndex: number;
  };
}) => {
  const scrollOffset = React.useRef(offset);
  scrollOffset.current = offset;
  const result = useLiveReading({
    live,
    pathAng,
    centerVerseId,
    scrollOffset,
    onRemotePosition,
    onSettings,
    settings,
  });
  latestReaderLabel = result.readerLabel;
  presence = { reportAway: result.reportAway, reportBack: result.reportBack };
  return null;
};

type ProbeProps = React.ComponentProps<typeof Probe>;

const mount = async (props: ProbeProps) => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = ReactTestRenderer.create(<Probe {...props} />);
  });
  return tree;
};

const baseProps = (
  live: LiveReadingRole | undefined,
  extra: Partial<ProbeProps> = {}
): ProbeProps => ({
  live,
  pathAng: 5,
  centerVerseId: 50,
  offset: 120,
  onRemotePosition: jest.fn(),
  ...extra,
});

beforeEach(() => {
  jest.clearAllMocks();
  handle = {
    close: jest.fn(),
    sendPosition: jest.fn(),
    sendSettings: jest.fn(),
    sendPresence: jest.fn(),
  };
  connectLiveMock.mockImplementation((options) => {
    listeners = options;
    return Promise.resolve(handle as never);
  });
});

describe('useLiveReading', () => {
  it('opens no socket for a personal path', async () => {
    await mount(baseProps(undefined));
    expect(connectLiveMock).not.toHaveBeenCalled();
  });

  it('reports the reader’s position while driving', async () => {
    await mount(baseProps({ sehajPathId: 'p1', driving: true }));

    expect(handle.sendPosition).toHaveBeenCalledWith({
      currentAng: 5,
      currentVerseId: 50,
      firstVisibleVerseId: 50,
      scrollPosition: 120,
    });
  });

  it('rounds the scroll offset, because the column is an Int', async () => {
    // A fractional offset failed the server's write outright, which cost the
    // reader their grace period on a drop.
    await mount(baseProps({ sehajPathId: 'p1', driving: true }, { offset: 120.7 }));

    expect(handle.sendPosition).toHaveBeenCalledWith(
      expect.objectContaining({ scrollPosition: 121 })
    );
  });

  it('never reports a negative offset from an overscroll bounce', async () => {
    await mount(baseProps({ sehajPathId: 'p1', driving: true }, { offset: -40 }));

    expect(handle.sendPosition).toHaveBeenCalledWith(
      expect.objectContaining({ scrollPosition: 0 })
    );
  });

  it('reports again when the reader moves', async () => {
    const tree = await mount(baseProps({ sehajPathId: 'p1', driving: true }));
    handle.sendPosition.mockClear();

    await act(async () => {
      tree.update(<Probe {...baseProps({ sehajPathId: 'p1', driving: true }, { pathAng: 6 })} />);
    });

    expect(handle.sendPosition).toHaveBeenCalledWith(expect.objectContaining({ currentAng: 6 }));
  });

  it('sends nothing while following', async () => {
    await mount(baseProps({ sehajPathId: 'p1', driving: false }));

    // Exactly one device drives. A follower reporting would move the group.
    expect(handle.sendPosition).not.toHaveBeenCalled();
  });

  it('applies the reader’s position while following', async () => {
    const onRemotePosition = jest.fn();
    await mount(baseProps({ sehajPathId: 'p1', driving: false }, { onRemotePosition }));

    await act(async () => {
      listeners.onPosition({
        currentAng: 9,
        currentVerseId: 90,
        scrollPosition: 0,
        sequence: 3,
      });
    });

    expect(onRemotePosition).toHaveBeenCalledWith(expect.objectContaining({ currentAng: 9 }));
  });

  it('does not apply anything to the reader’s own screen', async () => {
    const onRemotePosition = jest.fn();
    await mount(baseProps({ sehajPathId: 'p1', driving: true }, { onRemotePosition }));

    await act(async () => {
      listeners.onPosition({
        currentAng: 9,
        currentVerseId: 90,
        scrollPosition: 0,
        sequence: 3,
      });
    });

    // The reader IS the position; applying an echo would fight their scrolling.
    expect(onRemotePosition).not.toHaveBeenCalled();
  });

  it('starts a follower at the snapshot it joined on', async () => {
    const onRemotePosition = jest.fn();
    await mount(baseProps({ sehajPathId: 'p1', driving: false }, { onRemotePosition }));

    await act(async () => {
      listeners.onJoined({
        sessionId: 's1',
        readerLabel: 'Harpreet',
        currentAng: 42,
        currentVerseId: 420,
        scrollPosition: 0,
        sequence: 1,
      });
    });

    expect(onRemotePosition).toHaveBeenCalledWith(expect.objectContaining({ currentAng: 42 }));
  });

  it('shows the new reader’s name when the reading is handed over', async () => {
    await mount(baseProps({ sehajPathId: 'p1', driving: false }));
    await act(async () => {
      listeners.onJoined({
        sessionId: 's1',
        readerLabel: 'Amrit',
        currentAng: 42,
        currentVerseId: 420,
        scrollPosition: 0,
        sequence: 1,
      });
    });
    expect(latestReaderLabel).toBe('Amrit');

    await act(async () => {
      // The name must follow the hand-over even if the position fields are
      // unusable: who is reading is what the follower shows.
      listeners.onTakeoverCompleted?.({
        takeoverId: 't1',
        sessionId: 's2',
        readerMemberId: 'm2',
        readerLabel: 'Gurbaj',
      } as never);
    });

    expect(latestReaderLabel).toBe('Gurbaj');
  });

  it('does not reconnect when the callback changes on every page', async () => {
    const tree = await mount(baseProps({ sehajPathId: 'p1', driving: false }));
    expect(connectLiveMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      // A fresh closure, as `onRemotePosition` is on each render.
      tree.update(
        <Probe
          {...baseProps(
            { sehajPathId: 'p1', driving: false },
            {
              onRemotePosition: jest.fn(),
              pathAng: 6,
            }
          )}
        />
      );
    });

    // Reconnecting per page would drop the group's position and re-handshake
    // several times a minute.
    expect(connectLiveMock).toHaveBeenCalledTimes(1);
    expect(handle.close).not.toHaveBeenCalled();
  });

  it('closes the socket when the screen goes away', async () => {
    const tree = await mount(baseProps({ sehajPathId: 'p1', driving: false }));
    await act(async () => {
      tree.unmount();
    });
    expect(handle.close).toHaveBeenCalled();
  });
});

describe('sharing how the text is laid out', () => {
  const layout = { larivaar: true, paragraphMode: false, vishraam: true, fontSizeIndex: 3 };

  it('sends the reader’s layout once the socket is open', async () => {
    await mount(baseProps({ sehajPathId: 'p1', driving: true }, { settings: layout }));
    expect(handle.sendSettings).toHaveBeenCalledWith(layout);
  });

  it('re-advertises the reader state so a reconnected follower can recover', async () => {
    jest.useFakeTimers();
    const tree = await mount(baseProps({ sehajPathId: 'p1', driving: true }, { settings: layout }));

    await act(async () => {
      listeners.onJoined(null);
    });
    handle.sendPosition.mockClear();
    handle.sendSettings.mockClear();

    act(() => {
      jest.advanceTimersByTime(5_000);
    });

    expect(handle.sendPosition).toHaveBeenCalledWith(
      expect.objectContaining({ currentAng: 5, currentVerseId: 50 })
    );
    expect(handle.sendSettings).toHaveBeenCalledWith(layout);

    await act(async () => tree.unmount());
    jest.useRealTimers();
  });

  it('a covered reader sends nothing on the beat, and its spot at once when back', async () => {
    jest.useFakeTimers();
    const tree = await mount(baseProps({ sehajPathId: 'p1', driving: true }, { settings: layout }));
    await act(async () => {
      listeners.onJoined(null);
    });
    act(() => presence!.reportAway());
    handle.sendPosition.mockClear();
    handle.sendSettings.mockClear();

    // Progress (or a second reader) is over it: its old spot must not compete.
    act(() => {
      jest.advanceTimersByTime(15_000);
    });
    expect(handle.sendPosition).not.toHaveBeenCalled();
    expect(handle.sendSettings).not.toHaveBeenCalled();

    act(() => presence!.reportBack());
    expect(handle.sendPosition).toHaveBeenCalledTimes(1);
    act(() => {
      jest.advanceTimersByTime(5_000);
    });
    expect(handle.sendPosition).toHaveBeenCalledTimes(2);
    expect(handle.sendSettings).toHaveBeenCalledWith(layout);

    await act(async () => tree.unmount());
    jest.useRealTimers();
  });

  it('sends nothing while following — the reader is the source', async () => {
    await mount(baseProps({ sehajPathId: 'p1', driving: false }, { settings: layout }));
    expect(handle.sendSettings).not.toHaveBeenCalled();
  });

  it('gives a follower the reader’s layout', async () => {
    const onSettings = jest.fn();
    await mount(baseProps({ sehajPathId: 'p1', driving: false }, { onSettings }));

    await act(async () => {
      listeners.onSettings?.({ larivaar: true });
    });
    expect(onSettings).toHaveBeenCalledWith({ larivaar: true });
  });

  it('does not apply an echo to the reader’s own screen', async () => {
    const onSettings = jest.fn();
    await mount(baseProps({ sehajPathId: 'p1', driving: true }, { onSettings }));

    await act(async () => {
      listeners.onSettings?.({ larivaar: true });
    });
    // The reader owns these; applying an echo would fight their own controls.
    expect(onSettings).not.toHaveBeenCalled();
  });
});

describe('telling followers the reader stepped away', () => {
  let appStateListener: ((state: AppStateStatus) => void) | undefined;

  beforeEach(() => {
    appStateListener = undefined;
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      appStateListener = listener as (state: AppStateStatus) => void;
      return { remove: jest.fn() } as never;
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const mountReader = () => mount(baseProps({ sehajPathId: 'p1', driving: true }));

  it('says away for Progress/Streaks and back when the reader refocuses', async () => {
    await mountReader();
    handle.sendPresence.mockClear();

    act(() => presence!.reportAway());
    act(() => presence!.reportBack());

    expect(handle.sendPresence.mock.calls).toEqual([[true], [false]]);
  });

  it('does not say back on an ordinary focus with no away before it', async () => {
    await mountReader();
    handle.sendPresence.mockClear();

    act(() => presence!.reportBack());

    expect(handle.sendPresence).not.toHaveBeenCalled();
  });

  it('says away when the app goes to the background and back when it returns', async () => {
    await mountReader();
    handle.sendPresence.mockClear();

    act(() => appStateListener!('background'));
    act(() => appStateListener!('active'));

    expect(handle.sendPresence.mock.calls).toEqual([[true], [false]]);
  });

  it('stays away when the app returns while Progress/Streaks is still open', async () => {
    await mountReader();
    act(() => presence!.reportAway());
    handle.sendPresence.mockClear();

    act(() => appStateListener!('background'));
    act(() => appStateListener!('active'));

    expect(handle.sendPresence.mock.calls).toEqual([[true]]);
  });
});
