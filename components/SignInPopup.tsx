import React, { useCallback, useEffect, useState } from 'react';
import { useIsFocused } from '@react-navigation/native';
import { TouchableOpacity, View } from 'react-native';
import { AppText as Text } from './AppText';
import { Constants } from '@constants';
import { startLogin } from '@auth';
import { DialogStyles as styles } from '@styles';
import { trackEvent } from '@utils';
import { writeSyncPrefs } from '../store/syncPrefs';
import { useAppDispatch, useAppSelector } from '../store/hooks';
import { dismissSignInPopup } from '../store/slices/syncSlice';
import { Dialog } from './Dialog';

interface SignInPopupProps {
  /** Another Modal (the drawer) still owns the screen; wait until it is gone. */
  blocked?: boolean;
}

/**
 * Signed-out "log in to save your progress" popup. Shown once after a fresh
 * install and again after each logout (re-armed on logout). Both choices mark it
 * dismissed so it won't nag until the next logout.
 */
const SignInPopupComponent = ({ blocked = false }: SignInPopupProps) => {
  const dispatch = useAppDispatch();
  const status = useAppSelector((state) => state.auth.status);
  const checked = useAppSelector((state) => state.sync.signInPopupChecked);
  const dismissed = useAppSelector((state) => state.sync.signInPopupDismissed);
  const sessionExpired = useAppSelector((state) => state.sync.sessionExpired);

  const focused = useIsFocused();
  const eligible =
    !blocked && focused && status === 'signedOut' && checked && !dismissed && !sessionExpired;
  const [delayElapsed, setDelayElapsed] = useState(false);
  useEffect(() => {
    setDelayElapsed(false);
    if (!eligible) {
      return;
    }
    const timer = setTimeout(() => setDelayElapsed(true), 1000);
    return () => clearTimeout(timer);
  }, [eligible]);
  const isVisible = eligible && delayElapsed;

  const dismiss = useCallback(() => {
    dispatch(dismissSignInPopup());
    writeSyncPrefs({ signInPopupDismissed: true });
  }, [dispatch]);

  const onLogin = useCallback(() => {
    // The popup calls `startLogin` directly rather than going through the
    // drawer's button, so without this a login started here was invisible in
    // analytics — indistinguishable from the popup never converting.
    trackEvent('SignInPopup', 'click', 'login from popup');
    dismiss();
    startLogin();
  }, [dismiss]);

  return (
    <Dialog visible={isVisible} onRequestClose={dismiss}>
      <Text style={styles.title}>{Constants.LOGIN_SYNC_TITLE}</Text>
      <Text style={styles.message}>{Constants.LOGIN_SYNC_PROMPT}</Text>
      <View style={styles.actions}>
        <TouchableOpacity
          style={styles.secondaryButton}
          onPress={dismiss}
          accessibilityRole="button"
          accessibilityLabel={Constants.NOT_NOW}
        >
          <Text style={styles.secondaryText}>{Constants.NOT_NOW}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.primaryButton}
          onPress={onLogin}
          accessibilityRole="button"
          accessibilityLabel={Constants.LOGIN}
        >
          <Text style={styles.primaryText}>{Constants.LOGIN}</Text>
        </TouchableOpacity>
      </View>
    </Dialog>
  );
};

export const SignInPopup = React.memo(SignInPopupComponent);
