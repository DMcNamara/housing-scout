import { afterEach, describe, expect, it, vi } from 'vitest';
import { ResendEmailSender } from '../email/sender.js';

const message = { to: 'member@example.com', subject: 'Digest', html: '<p>Hi</p>' };

function stubResend(status: number, body: unknown) {
  const fetchMock = vi.fn(
    async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify(body), { status }),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('ResendEmailSender idempotency', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const sender = new ResendEmailSender({ apiKey: 're_test', defaultFrom: 'Test <t@example.com>' });
  const keyReused = {
    name: 'invalid_idempotent_request',
    statusCode: 409,
    message: 'Same idempotency key used with a different request payload.',
  };

  it('sends the Idempotency-Key header when a key is given', async () => {
    const fetchMock = stubResend(200, { id: 'msg-1' });
    await expect(sender.send({ ...message, idempotencyKey: 'digest/1' })).resolves.toEqual({
      messageId: 'msg-1',
    });
    const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(headers.get('Idempotency-Key')).toBe('digest/1');
  });

  it('treats a reused key as already delivered, but still throws other errors', async () => {
    stubResend(409, keyReused);
    await expect(sender.send({ ...message, idempotencyKey: 'digest/1' })).resolves.toEqual({});
    await expect(sender.send(message)).rejects.toThrow(/Resend send failed/);

    stubResend(409, { ...keyReused, name: 'concurrent_idempotent_requests' });
    await expect(sender.send({ ...message, idempotencyKey: 'digest/1' })).rejects.toThrow(
      /Resend send failed/,
    );
  });
});
