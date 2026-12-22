import { connect } from 'node:net';
import type { Scanner, ScanResult } from './storage.js';

/**
 * ClamAV over clamd's INSTREAM protocol (EVD-01). Fails closed: if clamd is unreachable, times out
 * or reports an error, the scan throws and the upload is refused, so an outage never lets a file
 * through unscanned.
 */
export class ClamAvScanner implements Scanner {
  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly timeoutMs: number,
  ) {}

  scan(data: Buffer): Promise<ScanResult> {
    return new Promise((resolve, reject) => {
      const socket = connect({ host: this.host, port: this.port });
      const chunks: Buffer[] = [];
      let settled = false;
      const done = (err: Error | null, result?: ScanResult) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        if (err) reject(err);
        else resolve(result!);
      };
      socket.setTimeout(this.timeoutMs, () => done(new Error('virus scanner timed out')));
      socket.on('error', (e) => done(new Error(`virus scanner unavailable: ${e.message}`)));
      socket.on('data', (c) => chunks.push(c));
      socket.on('end', () => {
        const reply = Buffer.concat(chunks).toString('utf8').replace(/\0/g, '').trim();
        if (/: OK$/.test(reply)) done(null, 'clean');
        else if (/ FOUND$/.test(reply)) done(null, 'infected');
        else done(new Error(`virus scanner error: ${reply.slice(0, 200) || 'empty reply'}`));
      });
      socket.on('connect', () => {
        socket.write('zINSTREAM\0');
        // clamd reads length-prefixed chunks and stops at a zero-length one.
        for (let i = 0; i < data.length; i += 64 * 1024) {
          const part = data.subarray(i, i + 64 * 1024);
          const len = Buffer.alloc(4);
          len.writeUInt32BE(part.length);
          socket.write(len);
          socket.write(part);
        }
        socket.write(Buffer.alloc(4));
      });
    });
  }

  /** PING/PONG, for the readiness check. */
  ping(): Promise<boolean> {
    return new Promise((resolve) => {
      const s = connect({ host: this.host, port: this.port });
      let out = '';
      s.setTimeout(2000, () => (s.destroy(), resolve(false)));
      s.on('error', () => resolve(false));
      s.on('data', (c) => (out += c.toString()));
      s.on('end', () => resolve(out.replace(/\0/g, '').trim() === 'PONG'));
      s.on('connect', () => s.write('zPING\0'));
    });
  }
}
