/** Chunked, resumable uploads to the API (game video and development video use the same protocol). */
import { ApiError, api } from "./api";

export const CHUNK = 8 * 1024 * 1024;

/**
 * Send `file` from byte `from` to `PUT {base}/upload?offset=N`, following the server's
 * "Resume from byte N" answers and backing off on dropped connections.
 */
export async function sendChunks(base: string, file: File, from: number, onProgress: (bytes: number) => void) {
  let offset = from;
  let failures = 0;
  while (offset < file.size) {
    const chunk = file.slice(offset, Math.min(offset + CHUNK, file.size));
    try {
      const r = await api<{ receivedBytes: number }>(`${base}/upload?offset=${offset}`, {
        method: "PUT",
        raw: chunk,
        headers: { "content-type": "application/octet-stream" },
      });
      offset = r.receivedBytes;
      failures = 0;
      onProgress(offset);
    } catch (err) {
      const m = err instanceof ApiError ? err.message.match(/Resume from byte (\d+)/) : null;
      if (m) {
        offset = Number(m[1]);
        continue;
      }
      if (++failures > 5) throw err;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** failures));
    }
  }
}
