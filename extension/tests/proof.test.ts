// @vitest-environment node
import { createHmac } from 'node:crypto';
import { expect, it } from 'vitest';
import { verifyService } from '../lib/sync';

it('binds each proof to the nonce and the responding port', async () => {
  const responder = (port: number): typeof fetch => async input => {
    const nonce = new URL(String(input)).searchParams.get('nonce');
    const proof = createHmac('sha256', 'secret').update(['savekit', port, nonce].join(':')).digest('hex');
    return Response.json({ proof });
  };
  const base = 'http://127.0.0.1:48722';
  expect(await verifyService(base, 'secret', responder(48722))).toBe(true);
  expect(await verifyService(base, 'secret', responder(48721))).toBe(false);
  expect(await verifyService(base, 'other', responder(48722))).toBe(false);
});
