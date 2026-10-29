import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { api } from "../api";
import { BrandMark } from "../components/BrandMark";

export function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const nav = useNavigate();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/login", { body: { email, password } });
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
          <h1>
            <span style={{ whiteSpace: "nowrap" }}>Every at-bat,</span> <span style={{ whiteSpace: "nowrap" }}>on tape.</span>
          </h1>
          <p>Game video, pitch-by-pitch logs and player profiles for the league. Sign in with the account your league admin set up.</p>
        </div>
        <span />
      </div>
      <form onSubmit={submit} aria-labelledby="signin-title">
        <h2 id="signin-title">Sign in</h2>
        <label className="field">
          <span>Email</span>
          <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label className="field">
          <span>Password</span>
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {error && <p className="error-text" role="alert">{error}</p>}
        <button className="btn primary" type="submit" disabled={busy} style={{ justifyContent: "center", minHeight: 44 }}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
        <p className="muted" style={{ fontSize: 13 }}>
          Forgot your password? Ask your league admin for a password reset link.
        </p>
      </form>
    </div>
  );
}
