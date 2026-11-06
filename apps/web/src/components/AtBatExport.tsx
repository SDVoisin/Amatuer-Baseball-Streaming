/**
 * Build an MP4 of one at-bat beside a strike-zone chart that fills in pitch by pitch (the GLC
 * Pitch Tracker's side-by-side export), then download it.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../api";
import { Dialog } from "./Dialog";

interface RenderT {
  id: string;
  status: "queued" | "running" | "done" | "failed";
  error: string | null;
  durationMs: number | null;
}

export function AtBatExport({ clipId, angle, title }: { clipId: string; angle: string; title: string }) {
  const [open, setOpen] = useState(false);
  const [renderId, setRenderId] = useState<string | null>(null);
  const start = useMutation({
    mutationFn: () => api<{ render: RenderT }>(`/api/clips/${clipId}/render`, { body: { angle, layout: "pitch_chart" } }),
    onSuccess: (r) => setRenderId(r.render.id),
  });
  const status = useQuery({
    queryKey: ["render", renderId],
    queryFn: () => api<{ render: RenderT; url: string | null }>(`/api/renders/${renderId}`),
    enabled: Boolean(renderId),
    refetchInterval: (q) => (q.state.data?.render.status === "done" || q.state.data?.render.status === "failed" ? false : 2000),
  });
  const r = status.data?.render;
  const url = status.data?.url;
  const close = () => {
    setOpen(false);
    // A finished video stays ready to download if the dialog is opened again for the same at-bat.
    if (r?.status === "failed") setRenderId(null);
  };
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Pitch chart video
      </button>
      <Dialog
        open={open}
        title="At-bat with pitch chart"
        onClose={close}
        footer={
          <>
            <button className="btn" type="button" onClick={close}>
              Close
            </button>
            {url ? (
              <a className="btn primary" href={`${url}?download=1`}>
                Download MP4
              </a>
            ) : (
              <button className="btn primary" type="button" disabled={Boolean(renderId) || start.isPending} onClick={() => start.mutate()}>
                Build video
              </button>
            )}
          </>
        }
      >
        <div className="stack">
          <p style={{ margin: 0 }}>
            <b>{title}</b>
          </p>
          <p className="muted" style={{ margin: 0 }}>
            Plays the at-bat beside a strike zone that fills in as each pitch is thrown, with the count, pitch type, velocity and result listed, and the
            outcome at the end. Ready to send to the player or post.
          </p>
          {start.error && <p className="error-text">{(start.error as Error).message}</p>}
          {renderId && !r && <span className="status working">Starting…</span>}
          {r && (r.status === "queued" || r.status === "running") && <span className="status working">Building the video… usually under a minute.</span>}
          {r?.status === "failed" && <p className="error-text">The video couldn't be built: {r.error}</p>}
          {url && <video src={url} controls playsInline style={{ width: "100%", borderRadius: 4, background: "#000" }} />}
        </div>
      </Dialog>
    </>
  );
}
