import { useCallback } from 'react';
import { usePreventRemove } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { showLeaveAnywayAlert, showSaveProgressAlert } from '@utils/alerts';
import { Routes } from '@constants';
import { store } from '../store';
import { RootStackParamList } from '../App';

type NavigationProp = NativeStackNavigationProp<RootStackParamList>;

interface UsePathNavigationProps {
  isAngNavigation: boolean;
  pathAng: number;
  pathId: number;
  setIsAngNavigation: (value: boolean) => void;
  updatePathAng: (angNumber: number) => void;
  navigation: NavigationProp;
  /** Persists the current position; resolves false if it could not be saved. */
  persistCurrentScroll: () => Promise<boolean>;
  /**
   * Stops the leave checkpoint writing on the way out.
   *
   * Leaving removes the screen, which fires the reader's `beforeRemove`
   * checkpoint — and that persists the ang currently on screen. When the user
   * has just declined to save, that is the ang they declined.
   */
  suppressLeaveSave: () => void;
}

export const usePathNavigation = ({
  isAngNavigation,
  pathAng,
  pathId,
  setIsAngNavigation,
  updatePathAng,
  navigation,
  persistCurrentScroll,
  suppressLeaveSave,
}: UsePathNavigationProps) => {
  const persistAndNavigate = useCallback(
    async (navigate: () => void) => {
      const saved = await persistCurrentScroll();
      if (!saved) {
        // Never trap the user: let them retry (stay) or leave anyway. Leaving is
        // their explicit choice, so we don't force them to stay on a broken disk.
        showLeaveAnywayAlert({ onLeaveAnyway: navigate });
        return;
      }
      navigate();
    },
    [persistCurrentScroll]
  );

  const confirmBeforeLeaving = useCallback(
    async (navigate: () => void, destinationLabel = 'Home') => {
      if (isAngNavigation) {
        const currentMatchedPath = store
          .getState()
          .paths.paths.find((path) => path.pathId === pathId);
        const lastSavedAngNumber = currentMatchedPath?.saveData.angNumber || 0;

        if (pathAng !== lastSavedAngNumber) {
          showSaveProgressAlert({
            onSaveAndGoBack: async () => {
              setIsAngNavigation(false);
              await persistAndNavigate(navigate);
            },
            onGoBackWithoutSaving: () => {
              // Before navigating: leaving triggers the reader's own checkpoint,
              // which would write the ang being abandoned.
              suppressLeaveSave();
              // Let `usePreventRemove` unregister its native-stack guard before
              // dispatching the confirmed exit. Without this, iOS sees the
              // discard action as another swipe-back and reopens this alert.
              setIsAngNavigation(false);
              updatePathAng(lastSavedAngNumber);
              setTimeout(navigate, 0);
            },
            destinationLabel,
          });
        } else {
          // Jumped back to the saved ang: nothing to ask. Switch the back
          // guard off before leaving, as the discard branch does, so the exit
          // never reaches it. Leaving with the guard still on got stuck here.
          await persistAndNavigate(() => {
            setIsAngNavigation(false);
            setTimeout(navigate, 0);
          });
        }
      } else {
        await persistAndNavigate(navigate);
      }
    },
    [
      isAngNavigation,
      pathAng,
      pathId,
      persistAndNavigate,
      setIsAngNavigation,
      updatePathAng,
      suppressLeaveSave,
    ]
  );

  const handleGoBack = useCallback(
    // Home already exists below Continue/Path. Pushing another Home retains the
    // whole paragraph reader in the stack; repeated reading sessions then pile
    // up native Text trees and progressively degrade scrolling/transitions.
    () => confirmBeforeLeaving(() => navigation.popTo(Routes.Home), 'Home'),
    [confirmBeforeLeaving, navigation]
  );

  return { handleGoBack, confirmBeforeLeaving };
};

/** A user "back": the iOS swipe, the header back button, or `goBack()`. */
export const isBackAction = (action: { type: string }) =>
  action.type === 'POP' || action.type === 'GO_BACK';

interface UseJumpedAngBackGuardProps {
  isAngNavigation: boolean;
  requestExit: () => void;
  navigation: Pick<NavigationProp, 'dispatch'>;
}

/**
 * Turns a back gesture on a jumped ang into the same save/discard question as
 * Android hardware back.
 *
 * Native-stack only stops the iOS swipe for routes registered through
 * `usePreventRemove`, so a plain `beforeRemove` listener is not enough.
 *
 * Only a back is stopped. Every other removal is the app leaving on purpose,
 * and goes through unchanged:
 *  - `popTo(Home)` after the user answered the question. Stopping it sent the
 *    exit back to `requestExit`, which asked again and popped again: back
 *    never left the reader when the jumped ang was the saved one.
 *  - `popTo(Home, { pathDeleted | pathMembershipEnded })`: there is nothing
 *    left to save, and Home must still get the params for its notice.
 *  - Finishing a turn, which has already saved.
 * Re-dispatching `data.action` is not stopped again: navigation marks it as
 * already checked for this screen. Same rule as the live-turn guard in
 * `useReadingSession`.
 */
export const useJumpedAngBackGuard = ({
  isAngNavigation,
  requestExit,
  navigation,
}: UseJumpedAngBackGuardProps) => {
  usePreventRemove(isAngNavigation, ({ data }) => {
    if (!isBackAction(data.action)) {
      navigation.dispatch(data.action);
      return;
    }
    requestExit();
  });
};
