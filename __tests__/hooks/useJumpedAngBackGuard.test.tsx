import { renderHook } from '@testing-library/react-native';
import { isBackAction, useJumpedAngBackGuard } from '../../hooks/usePathNavigation';

type Action = { type: string; payload?: unknown };
type PreventRemoveCallback = (options: { data: { action: Action } }) => void;
/** What the hook last asked navigation for: whether to prevent removal, and the handler. */
let preventRemove: { enabled: boolean; callback: PreventRemoveCallback } | undefined;
jest.mock('@react-navigation/native', () => ({
  usePreventRemove: (enabled: boolean, callback: PreventRemoveCallback) => {
    preventRemove = { enabled, callback };
  },
}));
jest.mock('../../store', () => ({ store: { getState: () => ({ paths: { paths: [] } }) } }));

const setup = (isAngNavigation: boolean) => {
  const requestExit = jest.fn();
  const dispatch = jest.fn();
  renderHook(() =>
    useJumpedAngBackGuard({ isAngNavigation, requestExit, navigation: { dispatch } as never })
  );
  /** Navigation reporting that it wants to remove the reader with `action`. */
  const remove = (action: Action) => preventRemove?.callback({ data: { action } });
  return { requestExit, dispatch, remove };
};

beforeEach(() => {
  preventRemove = undefined;
});

describe('the jumped-ang back guard', () => {
  it('stays out of the way when no ang was jumped to', () => {
    setup(false);
    expect(preventRemove?.enabled).toBe(false);
  });

  it('asks first: a swipe-back on a jumped ang opens the save question', () => {
    const { requestExit, dispatch, remove } = setup(true);

    remove({ type: 'POP' });
    remove({ type: 'GO_BACK' });

    expect(requestExit).toHaveBeenCalledTimes(2);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("lets the app's own popTo(Home) through, so back cannot loop on the saved ang", () => {
    // Jumping back to the saved ang asks nothing and pops straight to Home.
    // Stopping that pop sent it back to requestExit, which popped again.
    const { requestExit, dispatch, remove } = setup(true);
    const popToHome = { type: 'POP_TO', payload: { name: 'Home' } };

    remove(popToHome);

    expect(dispatch).toHaveBeenCalledWith(popToHome);
    expect(requestExit).not.toHaveBeenCalled();
  });

  it('keeps the params of a deleted-path exit, so Home can still show its notice', () => {
    const { requestExit, dispatch, remove } = setup(true);
    const deleted = { type: 'POP_TO', payload: { name: 'Home', params: { pathDeleted: true } } };

    remove(deleted);

    expect(dispatch).toHaveBeenCalledWith(deleted);
    expect(requestExit).not.toHaveBeenCalled();
  });

  it('lets a reset through, such as signing out', () => {
    const { requestExit, dispatch, remove } = setup(true);

    remove({ type: 'RESET' });

    expect(dispatch).toHaveBeenCalledWith({ type: 'RESET' });
    expect(requestExit).not.toHaveBeenCalled();
  });
});

describe('isBackAction', () => {
  it('is a back only for a pop or goBack', () => {
    expect(isBackAction({ type: 'POP' })).toBe(true);
    expect(isBackAction({ type: 'GO_BACK' })).toBe(true);
    expect(isBackAction({ type: 'POP_TO' })).toBe(false);
    expect(isBackAction({ type: 'NAVIGATE' })).toBe(false);
  });
});
