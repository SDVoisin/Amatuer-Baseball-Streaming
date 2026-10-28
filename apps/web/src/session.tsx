import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, createContext, useCallback, useContext, useEffect, useState } from "react";
import { type Me, api } from "./api";

interface SessionCtx {
  me: Me | null;
  loading: boolean;
  signOut: () => Promise<void>;
  can: {
    tag: boolean;
    coach: boolean;
    admin: boolean;
  };
  toast: (msg: string, bad?: boolean) => void;
}

const Ctx = createContext<SessionCtx | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ["me"],
    queryFn: () => api<Me>("/api/auth/me").catch(() => null),
    staleTime: 5 * 60_000,
  });
  const [toastMsg, setToast] = useState<{ msg: string; bad: boolean } | null>(null);
  useEffect(() => {
    if (!toastMsg) return;
    const t = setTimeout(() => setToast(null), toastMsg.bad ? 5000 : 2500);
    return () => clearTimeout(t);
  }, [toastMsg]);
  const signOut = useCallback(async () => {
    await api("/api/auth/logout", { method: "POST" });
    qc.clear();
    window.location.href = "/login";
  }, [qc]);
  const role = data?.user.role;
  const value: SessionCtx = {
    me: data ?? null,
    loading: isLoading,
    signOut,
    can: {
      tag: role === "admin" || role === "operator",
      coach: role === "admin" || role === "operator" || role === "coach",
      admin: role === "admin",
    },
    toast: (msg, bad = false) => setToast({ msg, bad }),
  };
  return (
    <Ctx.Provider value={value}>
      {children}
      {toastMsg && (
        <div className={`toast${toastMsg.bad ? " bad" : ""}`} role="status">
          {toastMsg.msg}
        </div>
      )}
    </Ctx.Provider>
  );
}

export function useSession() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSession outside provider");
  return v;
}
