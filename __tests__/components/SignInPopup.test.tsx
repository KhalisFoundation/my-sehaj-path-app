import React from 'react';
import { act, render, fireEvent } from '@testing-library/react-native';
import { Provider } from 'react-redux';
import { SignInPopup } from '../../components/SignInPopup';
import { makeStore } from '../../store';
import { hydrateSignInPopup } from '../../store/slices/syncSlice';
import { setSignedOut } from '../../store/slices/authSlice';
import { Constants } from '../../constants';

jest.mock('@auth', () => ({ startLogin: jest.fn() }));
jest.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));

describe('Home login prompt timing', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('waits one second then preserves dismissal behavior', async () => {
    const store = makeStore();
    store.dispatch(setSignedOut());
    store.dispatch(hydrateSignInPopup(false));
    const view = render(
      <Provider store={store}>
        <SignInPopup />
      </Provider>
    );
    expect(view.queryByText(Constants.LOGIN_SYNC_PROMPT)).toBeNull();
    await act(async () => {
      jest.advanceTimersByTime(999);
    });
    expect(view.queryByText(Constants.LOGIN_SYNC_PROMPT)).toBeNull();
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(view.getByText(Constants.LOGIN_SYNC_PROMPT)).toBeTruthy();
    fireEvent.press(view.getByLabelText(Constants.NOT_NOW));
    expect(store.getState().sync.signInPopupDismissed).toBe(true);
    expect(view.queryByText(Constants.LOGIN_SYNC_PROMPT)).toBeNull();
  });

  it('waits for the drawer to be gone before showing after logout', async () => {
    const store = makeStore();
    store.dispatch(setSignedOut());
    store.dispatch(hydrateSignInPopup(false));
    const view = render(
      <Provider store={store}>
        <SignInPopup blocked />
      </Provider>
    );
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    expect(view.queryByText(Constants.LOGIN_SYNC_PROMPT)).toBeNull();
    view.rerender(
      <Provider store={store}>
        <SignInPopup blocked={false} />
      </Provider>
    );
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    expect(view.getByText(Constants.LOGIN_SYNC_PROMPT)).toBeTruthy();
  });
});
