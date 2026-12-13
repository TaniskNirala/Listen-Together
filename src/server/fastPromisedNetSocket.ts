import net from 'node:net';
import { PromisedNetSockets } from 'telegram/extensions';
import type { ProxyInterface } from 'telegram/network/connection/TCPMTProxy';

const NET_SOCKET_CLOSED_ERROR = new Error('NetSocket was closed');

/**
 * High-throughput, low-allocation replacement for GramJS's default `PromisedNetSockets`.
 *
 * GramJS's built-in `PromisedNetSockets` shares a single module-global `Mutex` across every
 * socket and runs `Buffer.concat` on every ~1.4 KB TCP segment and every `read()` iteration
 * (O(N^2) allocations — ~360 MB of temporary buffers per 1 MB chunk, stalling low-CPU/RAM
 * containers and triggering OOM kills during parallel downloads).
 *
 * This implementation maintains a per-socket FIFO chunk queue with zero global locks and
 * performs a single copy per `readExactly(n)` call.
 */
export class FastPromisedNetSockets extends PromisedNetSockets {
  private netSocket: net.Socket | undefined;
  private isClosed = true;
  private chunks: Buffer[] = [];
  private headChunkIndex = 0;
  private headOffset = 0;
  private bufferedBytes = 0;
  private waiterResolve: ((hasData: boolean) => void) | null = null;
  private socksProxy: ProxyInterface | undefined;

  constructor(proxy?: ProxyInterface) {
    super(proxy);
    if (proxy && !('MTProxy' in proxy)) {
      if (!proxy.ip || !proxy.port || !proxy.socksType) {
        throw new Error(
          `Invalid sockets params: ip=${proxy.ip}, port=${proxy.port}, socksType=${proxy.socksType}`
        );
      }
      this.socksProxy = proxy;
    }
  }

  private markClosed(): void {
    if (this.isClosed) return;
    this.isClosed = true;
    if (this.waiterResolve) {
      const resolve = this.waiterResolve;
      this.waiterResolve = null;
      resolve(false);
    }
  }

  private pushChunk(chunk: Buffer): void {
    if (this.isClosed || chunk.length === 0) return;
    this.chunks.push(chunk);
    this.bufferedBytes += chunk.length;
    if (this.waiterResolve) {
      const resolve = this.waiterResolve;
      this.waiterResolve = null;
      resolve(true);
    }
  }

  private consumeBytes(requested: number): Buffer {
    const count = Math.min(requested, this.bufferedBytes);
    if (count <= 0) {
      return Buffer.alloc(0);
    }

    const out = Buffer.allocUnsafe(count);
    let written = 0;

    while (written < count && this.headChunkIndex < this.chunks.length) {
      const head = this.chunks[this.headChunkIndex];
      const available = head.length - this.headOffset;
      const needed = count - written;

      if (available <= needed) {
        head.copy(out, written, this.headOffset, head.length);
        written += available;
        this.headChunkIndex += 1;
        this.headOffset = 0;
      } else {
        head.copy(out, written, this.headOffset, this.headOffset + needed);
        written += needed;
        this.headOffset += needed;
      }
    }

    this.bufferedBytes -= written;

    if (this.headChunkIndex >= this.chunks.length) {
      this.chunks = [];
      this.headChunkIndex = 0;
      this.headOffset = 0;
      this.bufferedBytes = 0;
    } else if (this.headChunkIndex >= 32) {
      this.chunks = this.chunks.slice(this.headChunkIndex);
      this.headChunkIndex = 0;
    }

    return out;
  }

  private waitForAtLeast(targetBytes: number): Promise<boolean> {
    if (this.bufferedBytes >= targetBytes) return Promise.resolve(true);
    if (this.isClosed) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      this.waiterResolve = resolve;
    });
  }

  override async readExactly(number: number): Promise<Buffer> {
    if (number <= 0) {
      return Buffer.alloc(0);
    }
    while (this.bufferedBytes < number) {
      if (this.isClosed) {
        throw NET_SOCKET_CLOSED_ERROR;
      }
      const ok = await this.waitForAtLeast(number);
      if (!ok && this.bufferedBytes < number) {
        throw NET_SOCKET_CLOSED_ERROR;
      }
    }
    return this.consumeBytes(number);
  }

  override async read(number: number): Promise<Buffer> {
    if (number <= 0) {
      return Buffer.alloc(0);
    }
    if (this.bufferedBytes === 0) {
      if (this.isClosed) {
        throw NET_SOCKET_CLOSED_ERROR;
      }
      const ok = await this.waitForAtLeast(1);
      if (!ok && this.bufferedBytes === 0) {
        throw NET_SOCKET_CLOSED_ERROR;
      }
    }
    return this.consumeBytes(number);
  }

  override async readAll(): Promise<Buffer> {
    if (this.bufferedBytes === 0) {
      if (this.isClosed) {
        throw NET_SOCKET_CLOSED_ERROR;
      }
      const ok = await this.waitForAtLeast(1);
      if (!ok && this.bufferedBytes === 0) {
        throw NET_SOCKET_CLOSED_ERROR;
      }
    }
    return this.consumeBytes(this.bufferedBytes);
  }

  override async connect(port: number, ip: string): Promise<this> {
    this.chunks = [];
    this.headChunkIndex = 0;
    this.headOffset = 0;
    this.bufferedBytes = 0;
    this.waiterResolve = null;
    this.isClosed = false;

    if (this.socksProxy) {
      return super.connect(port, ip) as Promise<this>;
    }

    const socket = new net.Socket();
    socket.setNoDelay(true);
    this.netSocket = socket;

    return new Promise<this>((resolve, reject) => {
      let settled = false;

      const onConnectError = (err: Error) => {
        this.markClosed();
        socket.destroy();
        if (!settled) {
          settled = true;
          reject(err);
        }
      };

      socket.once('error', onConnectError);

      socket.on('data', (data: Buffer) => {
        this.pushChunk(data);
      });

      socket.on('close', () => {
        this.markClosed();
      });

      socket.connect(port, ip, () => {
        if (settled) return;
        settled = true;
        socket.removeListener('error', onConnectError);
        // Attach post-connect error listener so unexpected RST packets never trigger unhandled 'error' events
        socket.on('error', () => {
          this.markClosed();
        });
        resolve(this);
      });
    });
  }

  override write(data: Buffer): void {
    if (this.socksProxy) {
      super.write(data);
      return;
    }
    if (this.isClosed || !this.netSocket || this.netSocket.destroyed) {
      throw NET_SOCKET_CLOSED_ERROR;
    }
    this.netSocket.write(data);
  }

  override async close(): Promise<void> {
    if (this.socksProxy) {
      await super.close();
      this.markClosed();
      return;
    }
    this.markClosed();
    this.chunks = [];
    this.headChunkIndex = 0;
    this.headOffset = 0;
    this.bufferedBytes = 0;
    if (this.netSocket) {
      this.netSocket.destroy();
      this.netSocket.unref();
    }
  }

  override async receive(): Promise<void> {
    // Listeners are attached immediately inside connect() to avoid losing early bytes.
  }

  override toString(): string {
    return 'FastPromisedNetSocket';
  }
}
