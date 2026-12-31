import PostalMime from 'postal-mime';

const MAX_RAW_EMAIL_BYTES = 2 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 10_000;

export interface Env {
  WEBHOOK_URL: string;
  INBOUND_EMAIL_WEBHOOK_SECRET: string;
}

function bytesToHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function signWebhookPayload(
  secret: string,
  timestampSeconds: string,
  bodyText: string,
): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(`${timestampSeconds}.${bodyText}`),
  );
  return `v1=${bytesToHex(signature)}`;
}

async function postWithRetry(
  url: string,
  headers: Record<string, string>,
  body: string,
): Promise<Response> {
  let lastResponse: Response | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body,
        signal: controller.signal,
      });
      if (response.status < 500 || attempt === 1) {
        return response;
      }
      lastResponse = response;
    } finally {
      clearTimeout(timer);
    }
  }
  return lastResponse ?? new Response('Upstream error', { status: 502 });
}

export default {
  async email(message: ForwardableEmailMessage, env: Env): Promise<void> {
    if (message.rawSize > MAX_RAW_EMAIL_BYTES) {
      message.setReject('Message exceeds the 2 MB size limit.');
      return;
    }

    const rawBuffer = await new Response(message.raw).arrayBuffer();
    if (rawBuffer.byteLength > MAX_RAW_EMAIL_BYTES) {
      message.setReject('Message exceeds the 2 MB size limit.');
      return;
    }

    const parser = new PostalMime();
    const parsed = await parser.parse(rawBuffer);

    const providerMessageId =
      parsed.messageId?.trim() ||
      message.headers.get('message-id')?.trim() ||
      `cf-${crypto.randomUUID()}`;

    const toAddresses = parsed.to?.map((entry) => entry.address).filter(Boolean) ?? [];
    if (toAddresses.length === 0 && message.to) {
      toAddresses.push(message.to);
    }

    const payload = JSON.stringify({
      providerMessageId,
      from: parsed.from?.address || message.from,
      to: toAddresses,
      subject: parsed.subject ?? '',
      textBody: parsed.text ?? null,
      htmlBody: parsed.html ?? null,
    });

    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = await signWebhookPayload(
      env.INBOUND_EMAIL_WEBHOOK_SECRET,
      timestamp,
      payload,
    );

    const response = await postWithRetry(
      env.WEBHOOK_URL,
      {
        'content-type': 'application/json',
        'x-webhook-timestamp': timestamp,
        'x-webhook-signature': signature,
      },
      payload,
    );

    if (response.status === 404) {
      message.setReject('Unknown housing search forwarding address.');
      return;
    }
    if (!response.ok) {
      throw new Error(`Inbound email webhook failed with HTTP ${response.status}.`);
    }
  },
} satisfies ExportedHandler<Env>;
