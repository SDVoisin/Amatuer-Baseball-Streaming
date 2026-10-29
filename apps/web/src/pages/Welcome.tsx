/**
 * Opened from an invite or password-reset link: choose a password and you're signed in.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { api } from "../api";
import { BrandMark } from "../components/BrandMark";

export function WelcomePage() {
  const { token = "" } = useParams();
  const qc = useQueryClient();
  const nav = useNavigate();
  const link = useQuery({
    queryKey: ["link", token],
    queryFn: () => api<{ name: string; email: string; purpose: "invite" | "reset" }>(`/api/auth/links/${token}`),
    retry: false,
  });
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const invite = link.data?.purpose === "invite";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (pw.length < 10) return setError("Use at least 10 characters.");
    if (pw !== pw2) return setError("The two passwords don't match.");
    setBusy(true);
    try {
      await api(`/api/auth/links/${token}`, { body: { password: pw } });
      await qc.invalidateQueries({ queryKey: ["me"] });
      nav("/");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login">
      <div className="art">
        <div className="brand" style={{ fontSize: 26 }}>
          <BrandMark />
          Diamond Insights
        </div>
        <div>
          <h1>{invite ? "Welcome to the league's video." : "Choose a new password."}</h1>
          <p>Game video, pitch-by-pitch logs and player profiles for the league.</p>
        </div>
        <span />
      </div>
      {link.isLoading ? (
        <form aria-busy="true">
          <p className="muted">Checking your link…</p>
        </form>
      ) : link.error ? (
        <form>
          <h2>This link doesn't work any more</h2>
          <p>{(link.error as Error).message}</p>
          <Link to="/login" className="btn">
            Go to sign in
          </Link>
        </form>
      ) : (
        <form onSubmit={submit} aria-labelledby="welcome-title">
          <h2 id="welcome-title">{invite ? `Hi ${link.data!.name.split(" ")[0]}, set up your account` : "Reset your password"}</h2>
          <p className="muted" style={{ margin: 0 }}>
            You'll sign in as <strong>{link.data!.email}</strong>.
          </p>
          {/* Lets password managers save the right username. */}
          <input type="email" autoComplete="username" value={link.data!.email} readOnly hidden />
          <label className="field">
            <span>New password (at least 10 characters)</span>
            <input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} required minLength={10} autoFocus />
          </label>
          <label className="field">
            <span>Type it again</span>
            <input type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} required />
          </label>
          {error && (
            <p className="error-text" role="alert">
              {error}
            </p>
          )}
          <button className="btn primary" type="submit" disabled={busy} style={{ justifyContent: "center", minHeight: 44 }}>
            {busy ? "Saving…" : invite ? "Create my account" : "Save password and sign in"}
          </button>
        </form>
      )}
    </div>
  );
}
