/**
 * Your own account: name and password.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../api";
import { useSession } from "../session";

const ROLE_NAMES: Record<string, string> = {
  admin: "League admin",
  operator: "Video operator",
  coach: "Coach",
  player: "Player",
  parent: "Parent or guardian",
  recruiter: "Recruiter",
};

export function AccountPage() {
  const { me, toast } = useSession();
  const qc = useQueryClient();
  const [name, setName] = useState(me?.user.name ?? "");
  useEffect(() => setName(me?.user.name ?? ""), [me?.user.name]);
  const [pw, setPw] = useState({ current: "", next: "", again: "" });
  const [pwError, setPwError] = useState<string | null>(null);

  const saveName = useMutation({
    mutationFn: () => api("/api/auth/me", { method: "PATCH", body: { name } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["me"] });
      toast("Name saved");
    },
    onError: (e) => toast((e as Error).message, true),
  });
  const savePw = useMutation({
    mutationFn: () => api("/api/auth/password", { body: { current: pw.current, password: pw.next } }),
    onSuccess: () => {
      setPw({ current: "", next: "", again: "" });
      toast("Password changed. You've been signed out on your other devices.");
    },
    onError: (e) => setPwError((e as Error).message),
  });

  if (!me) return null;
  return (
    <main className="page" style={{ maxWidth: 720 }}>
      <div className="page-head">
        <h1>Your account</h1>
      </div>
      <section className="section">
        <div className="panel stack">
          <p style={{ margin: 0 }}>
            Signed in as <strong>{me.user.email}</strong>, {ROLE_NAMES[me.user.role]?.toLowerCase() ?? me.user.role}.
          </p>
          <form
            className="row"
            style={{ alignItems: "flex-end", gap: 12 }}
            onSubmit={(e) => {
              e.preventDefault();
              saveName.mutate();
            }}
          >
            <label className="field" style={{ flex: 1 }}>
              <span>Your name</span>
              <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
            </label>
            <button className="btn" type="submit" disabled={!name.trim() || name === me.user.name || saveName.isPending}>
              Save name
            </button>
          </form>
        </div>
      </section>
      <section className="section">
        <h2>Change password</h2>
        <form
          className="panel stack"
          onSubmit={(e) => {
            e.preventDefault();
            setPwError(null);
            if (pw.next.length < 10) return setPwError("Use at least 10 characters for the new password.");
            if (pw.next !== pw.again) return setPwError("The two new passwords don't match.");
            savePw.mutate();
          }}
        >
          <input type="email" autoComplete="username" value={me.user.email} readOnly hidden />
          <label className="field">
            <span>Current password</span>
            <input type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} required />
          </label>
          <label className="field">
            <span>New password (at least 10 characters)</span>
            <input type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} required />
          </label>
          <label className="field">
            <span>New password again</span>
            <input type="password" autoComplete="new-password" value={pw.again} onChange={(e) => setPw({ ...pw, again: e.target.value })} required />
          </label>
          {pwError && (
            <p className="error-text" role="alert" style={{ margin: 0 }}>
              {pwError}
            </p>
          )}
          <div>
            <button className="btn primary" type="submit" disabled={savePw.isPending}>
              Change password
            </button>
          </div>
        </form>
      </section>
    </main>
  );
}

export { ROLE_NAMES };
