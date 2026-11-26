/**
 * Read a TrackMan report screenshot: drop it, choose it, or paste it (a Mac screenshot copied with
 * Ctrl-Shift-Cmd-4 pastes straight in). The numbers it finds fill the session form for staff to
 * check; nothing is saved until they do.
 */
import { type TrackmanReading, combineReadings, readTrackmanReport } from "@diamond/shared";
import { useEffect, useRef, useState } from "react";
import { type OcrPass, readWords } from "../ocr";

// The same screenshot is read three ways and each number goes by majority, which irons out
// most single misreads (a dropped decimal point or minus sign, a doubled digit).
const PASSES: OcrPass[] = [
  { scale: 1, psm: "11" },
  { scale: 2, psm: "11" },
  { scale: 2, psm: "6", binarize: true },
];
import { Icon } from "./Icon";

export function TrackmanReader({ onRead }: { onRead: (r: TrackmanReading, file: File) => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<{ busy: boolean; label?: string; pct?: number; error?: string; done?: string }>({ busy: false });
  const [drag, setDrag] = useState(false);

  const read = async (file: File | undefined) => {
    if (!file || state.busy) return;
    if (!file.type.startsWith("image/")) {
      setState({ busy: false, error: "Choose a screenshot (PNG or JPG). PDFs can still be attached below." });
      return;
    }
    setState({ busy: true, label: "Getting the reader ready", pct: 0 });
    try {
      const readings: (TrackmanReading | null)[] = [];
      for (const [i, pass] of PASSES.entries()) {
        const words = await readWords(file, pass, (label, pct) =>
          setState({ busy: true, label: label === "Reading the numbers" ? `Reading the numbers (pass ${i + 1} of ${PASSES.length})` : label, pct: Math.round(((i + pct / 100) / PASSES.length) * 100) }),
        );
        readings.push(readTrackmanReport(words));
      }
      const r = combineReadings(readings);
      if (!r) {
        setState({ busy: false, error: "Couldn't find a TrackMan table in that image. Include the row of headings (Pitch Type, MPH… or Hit, EV…) in the screenshot." });
        return;
      }
      onRead(r, file);
      setState({
        busy: false,
        done: r.kind === "bullpen" ? `Read ${r.pitchTypes.length} pitch ${r.pitchTypes.length === 1 ? "type" : "types"}.` : `Read the session${r.balls ? ` and ${r.balls} batted balls` : ""}.`,
      });
    } catch (e) {
      setState({ busy: false, error: `The screenshot couldn't be read: ${(e as Error).message}` });
    }
  };

  // Paste a screenshot anywhere on the page.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const item = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith("image/"));
      if (!item) return;
      e.preventDefault();
      const blob = item.getAsFile();
      if (blob) void read(new File([blob], `trackman-${new Date().toISOString().slice(0, 10)}.png`, { type: blob.type }));
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  });

  return (
    <div
      className={`tm-reader${drag ? " over" : ""}${state.busy ? " busy" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        void read(e.dataTransfer.files[0]);
      }}
    >
      <Icon name="trackman" size={26} />
      <div className="tm-reader-text">
        <b>Fill in from a TrackMan screenshot</b>
        {state.busy ? (
          <span>
            {state.label}… {state.pct ? `${state.pct}%` : ""}
          </span>
        ) : state.error ? (
          <span className="error-text">{state.error}</span>
        ) : state.done ? (
          <span className="ok-text">{state.done} Check the highlighted numbers against the report, then save.</span>
        ) : (
          <span className="muted">Drop or paste a screenshot of the report's table, or choose one. It's read on this device and attached to the session.</span>
        )}
      </div>
      <button className="btn" type="button" disabled={state.busy} onClick={() => fileRef.current?.click()}>
        {state.busy ? "Reading…" : "Choose screenshot"}
      </button>
      <input ref={fileRef} className="sr-only" type="file" accept="image/*" onChange={(e) => void read(e.target.files?.[0])} />
      {state.busy && (
        <div className="progress" aria-hidden="true">
          <div style={{ width: `${state.pct ?? 0}%` }} />
        </div>
      )}
    </div>
  );
}
