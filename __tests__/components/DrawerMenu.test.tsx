import React, { useState } from 'react';
import { Alert, Modal, Platform } from 'react-native';
import { Provider } from 'react-redux';
import { act, fireEvent, render } from '@testing-library/react-native';
import { DrawerMenu } from '../../components/DrawerMenu';
import { Constants } from '../../constants';
import { store } from '../../store';
import { setSignedIn, setSignedOut } from '../../store/slices/authSlice';
import { hydrateEmptySync, markSettingsDirty } from '../../store/slices/syncSlice';
import { setOnline } from '../../store/slices/networkSlice';

jest.mock('../../icons', () => new Proxy({}, { get: () => () => null }));
jest.mock('../../icons/Donation.icon', () => ({ DonationIcon: () => null }));
jest.mock('../../icons/SaveIconMenu.icon', () => ({ SaveIconMenu: () => null }));
jest.mock('../../icons/SettingsMenu.icon', () => ({ SettingsMenu: () => null }));
jest.mock('../../auth', () => ({ startLogin: jest.fn(), logout: jest.fn() }));
jest.mock('@react-native-community/blur', () => ({ BlurView: () => null }));

/** The drawer as a screen uses it: open, and closed again by its own onClose. */
const Harness = ({ onNavigate }: { onNavigate: jest.Mock }) => {
  const [visible, setVisible] = useState(true);
  return (
    <Provider store={store}>
      <DrawerMenu
        isVisible={visible}
        onClose={() => setVisible(false)}
        onNavigate={onNavigate}
        showOnlyHomeItems
      />
    </Provider>
  );
};

beforeEach(() => {
  jest.useFakeTimers();
});
const originalOS = Platform.OS;

afterEach(() => {
  Object.defineProperty(Platform, 'OS', { value: originalOS });
  jest.useRealTimers();
});

describe('choosing a destination in the drawer', () => {
  it('blocks offline logout with pending changes without clearing the account', async () => {
    store.dispatch(hydrateEmptySync());
    store.dispatch(
      setSignedIn({
        token: 'token',
        email: 'reader@example.com',
        firstname: 'Reader',
        lastname: '',
      })
    );
    store.dispatch(markSettingsDirty({ at: Date.now() }));
    store.dispatch(setOnline(false));
    const alert = jest.spyOn(Alert, 'alert');
    const view = render(<Harness onNavigate={jest.fn()} />);
    fireEvent.press(view.getByLabelText(Constants.LOGOUT));
    expect(alert).toHaveBeenCalledWith(
      'No internet connection',
      expect.any(String),
      expect.any(Array)
    );
    expect(store.getState().auth.status).toBe('signedIn');
    expect(store.getState().sync.pendingSettingsUpdatedAt).not.toBeNull();
    view.unmount();
    store.dispatch(setOnline(true));
    store.dispatch(setSignedOut());
    store.dispatch(hydrateEmptySync());
    alert.mockRestore();
  });
  it('opens it only once the drawer has finished closing', async () => {
    // Navigating first left the drawer's full-screen layer over the new screen
    // for the whole close animation: Settings appeared under a white veil with
    // the previous screen's text showing through.
    const onNavigate = jest.fn();
    const view = render(<Harness onNavigate={onNavigate} />);
    await act(async () => {
      jest.advanceTimersByTime(400); // let it open
    });

    fireEvent.press(view.getByText(Constants.SETTINGS));
    expect(onNavigate).not.toHaveBeenCalled();

    await act(async () => {
      jest.advanceTimersByTime(400); // the close animation
    });

    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledWith('Setting');
  });

  it('goes nowhere when the drawer is simply closed', async () => {
    const onNavigate = jest.fn();
    const view = render(<Harness onNavigate={onNavigate} />);
    await act(async () => {
      jest.advanceTimersByTime(400);
    });

    fireEvent.press(view.getByLabelText(Constants.CLOSE_MENU));
    await act(async () => {
      jest.advanceTimersByTime(400);
    });

    expect(onNavigate).not.toHaveBeenCalled();
  });
});

const renderDrawer = (isVisible: boolean, onClosed: () => void) => (
  <Provider store={store}>
    <DrawerMenu
      isVisible={isVisible}
      onClose={jest.fn()}
      onNavigate={jest.fn()}
      onClosed={onClosed}
    />
  </Provider>
);

const closeDrawer = (onClosed: () => void) => {
  const view = render(renderDrawer(true, onClosed));
  view.rerender(renderDrawer(false, onClosed));
  act(() => {
    jest.runAllTimers();
  });
  return view;
};

describe('the drawer reporting that it has closed', () => {
  it("waits for iOS to dismiss the drawer's window, not for the slide-out", () => {
    // iOS cannot present another Modal (the Finish sheet) until this one is
    // really gone, which is what `onDismiss` reports.
    Object.defineProperty(Platform, 'OS', { value: 'ios' });
    const onClosed = jest.fn();

    const view = closeDrawer(onClosed);

    expect(onClosed).not.toHaveBeenCalled();
    expect(view.UNSAFE_getByType(Modal).props.onDismiss).toBe(onClosed);
  });

  it('reports it when the slide-out ends on Android, which has no onDismiss', () => {
    Object.defineProperty(Platform, 'OS', { value: 'android' });
    const onClosed = jest.fn();

    closeDrawer(onClosed);

    expect(onClosed).toHaveBeenCalledTimes(1);
  });
});
