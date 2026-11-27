/**
 * Edit a player's profile: name, positions, bats/throws, height, weight, class, school, hometown,
 * birth date and bio. Staff can edit anyone; a player can edit their own profile and a parent
 * their child's. Staff also set the jersey number on the player's current team, and for alumni
 * where they are now.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { type Profile, api } from "../api";
import { useSession } from "../session";
import { Dialog } from "./Dialog";

/** Positions as coaches write them; the first one picked is the primary. */
export const POSITIONS = ["RHP", "LHP", "C", "1B", "2B", "3B", "SS", "LF", "CF", "RF", "OF", "IF", "UT", "DH"];

export function EditPlayerDialog({ d, onClose }: { d: Profile; onClose: () => void }) {
  const p = d.player;
  const qc = useQueryClient();
  const { can, toast } = useSession();
  const team = d.teams[0];
  const [f, setF] = useState({
    firstName: p.firstName,
    lastName: p.lastName,
    bats: p.bats ?? "",
    throws: p.throws ?? "",
    feet: p.heightIn ? String(Math.floor(p.heightIn / 12)) : "",
    inches: p.heightIn ? String(p.heightIn % 12) : "",
    weightLb: p.weightLb != null ? String(p.weightLb) : "",
    gradYear: p.gradYear != null ? String(p.gradYear) : "",
    birthDate: p.birthDate ?? "",
    school: p.school ?? "",
    hometown: p.hometown ?? "",
    bio: p.bio ?? "",
    jersey: team?.jersey ?? "",
    nowAt: p.nowAt ?? "",
  });
  // Primary first, then the others in the order picked.
  const [positions, setPositions] = useState<string[]>(() => {
    const all = [p.primaryPosition, ...(p.positions ?? [])].filter((x): x is string => Boolean(x)).map((x) => x.toUpperCase());
    return [...new Set(all)];
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const togglePosition = (pos: string) => setPositions((xs) => (xs.includes(pos) ? xs.filter((x) => x !== pos) : [...xs, pos]));
  const makePrimary = (pos: string) => setPositions((xs) => [pos, ...xs.filter((x) => x !== pos)]);
  const extra = positions.filter((x) => !POSITIONS.includes(x));

  const heightIn = f.feet.trim() ? Number(f.feet) * 12 + (Number(f.inches) || 0) : null;
  const problems = [
    !f.firstName.trim() || !f.lastName.trim() ? "First and last name are needed" : null,
    heightIn != null && (heightIn < 48 || heightIn > 90) ? "Height should be between 4'0\" and 7'6\"" : null,
    f.weightLb && (Number(f.weightLb) < 50 || Number(f.weightLb) > 400) ? "Weight should be between 50 and 400 lb" : null,
    f.gradYear && (Number(f.gradYear) < 2000 || Number(f.gradYear) > 2100) ? "Class year looks off" : null,
  ].filter(Boolean) as string[];

  const save = useMutation({
    mutationFn: async () => {
      await api(`/api/players/${p.id}`, {
        method: "PATCH",
        body: {
          firstName: f.firstName.trim(),
          lastName: f.lastName.trim(),
          bats: f.bats || null,
          throws: f.throws || null,
          primaryPosition: positions[0] ?? null,
          positions: positions.length ? positions : null,
          heightIn,
          weightLb: f.weightLb ? Number(f.weightLb) : null,
          gradYear: f.gradYear ? Number(f.gradYear) : null,
          birthDate: f.birthDate || null,
          school: f.school.trim() || null,
          hometown: f.hometown.trim() || null,
          bio: f.bio.trim() || null,
        },
      });
      if (can.coach && team && f.jersey.trim() !== (team.jersey ?? "")) {
        await api(`/api/teams/${team.teamId}/roster`, { body: { playerId: p.id, jerseyNumber: f.jersey.trim() || null } });
      }
      if (can.coach && p.alumniYear != null && f.nowAt.trim() !== (p.nowAt ?? "")) {
        await api(`/api/players/${p.id}/alumni`, { method: "PATCH", body: { alumni: true, alumniYear: p.alumniYear, nowAt: f.nowAt.trim() || null } });
      }
    },
    onSuccess: () => {
      for (const k of ["profile", "dev-roster", "alumni", "players", "roster", "development"]) qc.invalidateQueries({ queryKey: [k] });
      toast("Profile saved");
      onClose();
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (problems.length) return toast(problems[0]!, true);
    save.mutate();
  };

  return (
    <Dialog
      open
      wide
      title={`Edit ${p.firstName} ${p.lastName}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="submit" form="edit-player" disabled={save.isPending}>
            {save.isPending ? "Saving…" : "Save profile"}
          </button>
        </>
      }
    >
      <form id="edit-player" className="alumni-form" onSubmit={submit}>
        <label className="field">
          First name
          <input value={f.firstName} onChange={set("firstName")} maxLength={60} required />
        </label>
        <label className="field">
          Last name
          <input value={f.lastName} onChange={set("lastName")} maxLength={60} required />
        </label>

        <fieldset className="span-2 position-picker">
          <legend>Positions</legend>
          <p className="muted" style={{ margin: "0 0 6px" }}>
            Tap every position they play. The first one is their main position{positions[0] ? `: ${positions[0]}` : ""}.
          </p>
          <div className="chip-row">
            {[...POSITIONS, ...extra].map((pos) => {
              const i = positions.indexOf(pos);
              return (
                <button key={pos} type="button" className={`chip${i === 0 ? " primary-pos" : ""}`} aria-pressed={i >= 0} onClick={() => togglePosition(pos)}>
                  {pos}
                  {i === 0 && <small> main</small>}
                </button>
              );
            })}
          </div>
          {positions.length > 1 && (
            <label className="field" style={{ maxWidth: 220, marginTop: 8 }}>
              Main position
              <select value={positions[0]} onChange={(e) => makePrimary(e.target.value)}>
                {positions.map((pos) => (
                  <option key={pos}>{pos}</option>
                ))}
              </select>
            </label>
          )}
        </fieldset>

        <div className="span-2 body-row">
          <label className="field">
            Bats
            <select value={f.bats} onChange={set("bats")}>
              <option value="">–</option>
              <option value="R">Right</option>
              <option value="L">Left</option>
              <option value="S">Switch</option>
            </select>
          </label>
          <label className="field">
            Throws
            <select value={f.throws} onChange={set("throws")}>
              <option value="">–</option>
              <option value="R">Right</option>
              <option value="L">Left</option>
            </select>
          </label>
          <label className="field">
            Height (ft)
            <input inputMode="numeric" value={f.feet} onChange={(e) => setF((x) => ({ ...x, feet: e.target.value.replace(/\D/g, "").slice(0, 1) }))} />
          </label>
          <label className="field">
            (in)
            <input
              inputMode="numeric"
              value={f.inches}
              onChange={(e) => {
                const v = e.target.value.replace(/\D/g, "").slice(0, 2);
                setF((x) => ({ ...x, inches: v && Number(v) > 11 ? "11" : v }));
              }}
            />
          </label>
          <label className="field">
            Weight (lb)
            <input inputMode="numeric" value={f.weightLb} onChange={(e) => setF((x) => ({ ...x, weightLb: e.target.value.replace(/\D/g, "").slice(0, 3) }))} />
          </label>
        </div>
        <label className="field">
          Class of (high school grad year)
          <input type="number" min={2000} max={2100} value={f.gradYear} onChange={set("gradYear")} />
        </label>
        <label className="field">
          Birth date
          <input type="date" value={f.birthDate} onChange={set("birthDate")} />
        </label>
        <label className="field">
          School
          <input value={f.school} onChange={set("school")} maxLength={120} />
        </label>
        <label className="field">
          Hometown
          <input value={f.hometown} onChange={set("hometown")} maxLength={120} />
        </label>
        {can.coach && team && (
          <label className="field">
            Jersey number ({team.name})
            <input value={f.jersey} onChange={(e) => setF((x) => ({ ...x, jersey: e.target.value.replace(/[^\d]/g, "").slice(0, 3) }))} inputMode="numeric" />
          </label>
        )}
        {can.coach && p.alumniYear != null && (
          <label className="field">
            Now at (school or team)
            <input value={f.nowAt} onChange={set("nowAt")} maxLength={120} />
          </label>
        )}
        <label className="field span-2">
          About
          <textarea rows={3} value={f.bio} onChange={set("bio")} maxLength={2000} placeholder="A line or two for coaches and scouts" />
        </label>
        {problems.length > 0 && (
          <p className="error-text span-2" style={{ margin: 0 }}>
            {problems[0]}
          </p>
        )}
      </form>
    </Dialog>
  );
}
