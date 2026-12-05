/**
 * Video uploads that keep going while you move around the app. Each file is sent in resumable
 * chunks; the queue remembers progress so any list can show it.
 */
import { useSyncExternalStore } from "react";
import { api } from "./api";
import type { DevVideo } from "./dev/types";
import { sendChunks } from "./upload";

export interface QueuedUpload {
  key: string;
  playerId: string;
  name: string;
  videoId: string | null;
  pct: number;
  state: "waiting" | "sending" | "done" | "failed";
  error?: string;
}

let items: QueuedUpload[] = [];
const listeners = new Set<() => void>();
const emit = () => {
  items = [...items];
  for (const l of listeners) l();
};
const update = (key: string, patch: Partial<QueuedUpload>) => {
  items = items.map((i) => (i.key === key ? { ...i, ...patch } : i));
  emit();
};

export function useUploads(playerId?: string) {
  const all = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => items,
  );
  return playerId ? all.filter((i) => i.playerId === playerId) : all;
}

export interface UploadMeta {
  kind: string;
  category: string;
  shared: boolean;
  recordedOn: string;
  notes: string | null;
  tmSessionId?: string | null;
  /** A title for a single file; several files are titled from their file names. */
  title?: string;
}

const titleFromFile = (name: string) =>
  name
    .replace(/\.[^.]+$/, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120) || "Video";

/** Queue files for upload, one after another. onCreated fires as each video record is made. */
export async function queueUploads(playerId: string, files: File[], meta: UploadMeta, onChange: () => void, onCreated?: (videoId: string, file: File) => void) {
  const batch = files.map((f, i) => ({ file: f, key: `${Date.now()}-${i}-${f.name}` }));
  items = [...items.filter((i) => i.state !== "done"), ...batch.map(({ file, key }) => ({ key, playerId, name: file.name, videoId: null, pct: 0, state: "waiting" as const }))];
  emit();
  for (const { file, key } of batch) {
    try {
      update(key, { state: "sending" });
      const { video } = await api<{ video: DevVideo }>(`/api/players/${playerId}/dev-videos`, {
        body: { ...meta, filename: file.name, sizeBytes: file.size, title: files.length === 1 && meta.title ? meta.title : titleFromFile(file.name) },
      });
      update(key, { videoId: video.id });
      onCreated?.(video.id, file);
      onChange();
      await sendChunks(`/api/dev-videos/${video.id}`, file, 0, (b) => update(key, { pct: Math.round((100 * b) / file.size) }));
      await api(`/api/dev-videos/${video.id}/complete`, { method: "POST" });
      update(key, { state: "done", pct: 100 });
      onChange();
    } catch (e) {
      update(key, { state: "failed", error: (e as Error).message });
    }
  }
}

// Leaving the page would stop an upload part-way, so ask first.
if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", (e) => {
    if (items.some((i) => i.state === "sending" || i.state === "waiting")) e.preventDefault();
  });
}
