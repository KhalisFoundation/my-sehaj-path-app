import React from 'react';
import { Modal, Platform } from 'react-native';
import { Provider } from 'react-redux';
import { act, render } from '@testing-library/react-native';
import { DrawerMenu } from '../../components/DrawerMenu';
import { store } from '../../store';

jest.mock('@react-native-community/blur', () => ({ BlurView: () => null }));
// The icons are SVG components; their drawing is not what this test is about.
jest.mock('@icons', () => new Proxy({}, { get: () => () => null }));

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

const originalOS = Platform.OS;

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  Object.defineProperty(Platform, 'OS', { value: originalOS });
  jest.useRealTimers();
});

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
