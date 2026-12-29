import { sehajPathSlotsControllerUpdate } from '../../api/generated/sdk.gen';
import { store } from '../../store';
import { updateSlot } from '../../store/groupApi';
import { setSignedIn } from '../../store/slices/authSlice';

jest.mock('../../api/generated/sdk.gen', () => ({ sehajPathSlotsControllerUpdate: jest.fn() }));
jest.mock('../../utils/crashlytics', () => ({ logBreadcrumb: jest.fn(), recordError: jest.fn() }));

const updateMock = sehajPathSlotsControllerUpdate as jest.Mock;

const refusedWith = (message: unknown) =>
  updateMock.mockResolvedValueOnce({
    error: { statusCode: 400, message },
    response: { status: 400 },
  });

const update = () =>
  updateSlot('p1', 'slot-1', new Date('2030-01-15T10:00:00Z'), new Date('2030-01-15T10:15:00Z'));

beforeEach(() => {
  jest.clearAllMocks();
  store.dispatch(
    setSignedIn({ token: 't', email: 'reader@example.com', firstname: 'R', lastname: 'S' })
  );
});

describe('the message a refused turn update shows', () => {
  it('is the generic one for request validation, not a field name', async () => {
    // What an API that does not know a field yet answers, e.g. an app sending
    // `stopRepeating` before the API change is deployed.
    refusedWith(['property stopRepeating should not exist']);

    const result = await update();

    expect(result).toEqual(
      expect.objectContaining({ ok: false, status: 400, message: 'Could not update that turn.' })
    );
  });

  it("is the API's own wording when the API explains the refusal", async () => {
    refusedWith('That time overlaps a slot already booked');

    const result = await update();

    expect(result).toEqual(
      expect.objectContaining({ ok: false, message: 'That time overlaps a slot already booked' })
    );
  });
});
