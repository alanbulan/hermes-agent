import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, type AuthBootstrapResponse, type AuthenticatedUser, type SetupAdminRequest } from "@/lib/api";

interface AuthContextValue {
  user: AuthenticatedUser | null;
  authenticated: boolean;
  loading: boolean;
  bootstrap: AuthBootstrapResponse | null;
  bootstrapLoading: boolean;
  permissions: string[];
  refresh: () => Promise<void>;
  refreshBootstrap: () => Promise<void>;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  setupAdmin: (payload: SetupAdminRequest) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthenticatedUser | null>(null);
  const [permissions, setPermissions] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [bootstrap, setBootstrap] = useState<AuthBootstrapResponse | null>(null);
  const [bootstrapLoading, setBootstrapLoading] = useState(true);

  const refreshBootstrap = useCallback(async () => {
    setBootstrapLoading(true);
    try {
      const nextBootstrap = await api.getAuthBootstrap();
      setBootstrap(nextBootstrap);
    } catch {
      setBootstrap(null);
    } finally {
      setBootstrapLoading(false);
    }
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const status = await api.getAuthStatus();
      if (status.authenticated && status.user) {
        setUser(status.user);
        setPermissions(status.permissions ?? []);
      } else {
        setUser(null);
        setPermissions([]);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void Promise.all([refreshBootstrap(), refresh()]);
  }, [refresh, refreshBootstrap]);

  const login = useCallback(async (username: string, password: string) => {
    await api.login(username, password);
    await Promise.all([refreshBootstrap(), refresh()]);
  }, [refresh, refreshBootstrap]);

  const logout = useCallback(async () => {
    await api.logout();
    setUser(null);
    setPermissions([]);
    await refreshBootstrap();
  }, [refreshBootstrap]);

  const setupAdmin = useCallback(async (payload: SetupAdminRequest) => {
    await api.setupAdmin(payload);
    await Promise.all([refreshBootstrap(), refresh()]);
  }, [refresh, refreshBootstrap]);

  const value = useMemo<AuthContextValue>(() => ({
    user,
    authenticated: !!user,
    loading,
    bootstrap,
    bootstrapLoading,
    permissions,
    refresh,
    refreshBootstrap,
    login,
    logout,
    setupAdmin,
  }), [user, loading, bootstrap, bootstrapLoading, permissions, refresh, refreshBootstrap, login, logout, setupAdmin]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
