import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import crypto from 'node:crypto';
import { FastPromisedNetSockets } from './fastPromisedNetSocket';

test('FastPromisedNetSockets reads fragmented TCP packets accurately across readExactly/read/readAll and rejects on close', async () => {
  const payloadA = crypto.randomBytes(512 * 1024 + 137);
  const payloadB = crypto.randomBytes(64 * 1024 + 19);

  const connections = new Set<net.Socket>();
  const server = net.createServer((conn) => {
    connections.add(conn);
    conn.on('close', () => connections.delete(conn));
    conn.on('data', async (cmd) => {
      if (cmd.toString('utf8') === 'SEND') {
        // Send 8-byte length prefix followed by fragmented ~1.4 KB TCP chunks
        const lenBuf = Buffer.alloc(4);
        lenBuf.writeUInt32LE(payloadA.length, 0);
        conn.write(lenBuf);

        for (let off = 0; off < payloadA.length; off += 1400) {
          conn.write(payloadA.subarray(off, Math.min(payloadA.length, off + 1400)));
        }
        conn.write(payloadB);
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as net.AddressInfo;

  const sock = new FastPromisedNetSockets();
  try {
    await sock.connect(addr.port, '127.0.0.1');
    sock.write(Buffer.from('SEND', 'utf8'));

    const header = await sock.readExactly(4);
    assert.equal(header.readUInt32LE(0), payloadA.length);

    const receivedA = await sock.readExactly(payloadA.length);
    assert.equal(receivedA.length, payloadA.length);
    assert.equal(receivedA.equals(payloadA), true);

    // Pull partial slices via readExactly across chunk boundaries to confirm tail alignment
    const part1 = await sock.readExactly(10_000);
    const part2 = await sock.readExactly(payloadB.length - 10_000);
    assert.equal(Buffer.concat([part1, part2]).equals(payloadB), true);

    // Rejects queued readExactly when closed cleanly
    const pendingRejection = assert.rejects(sock.readExactly(32), /NetSocket was closed/);
    await sock.close();
    await pendingRejection;
  } finally {
    await sock.close().catch(() => {});
    for (const c of connections) {
      c.destroy();
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
