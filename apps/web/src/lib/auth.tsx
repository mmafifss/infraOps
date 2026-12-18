import { createContext, useContext, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch, setCsrfToken } from './api';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: 'admin' | 'operator' | 'viewer';
  totpEnabled?: boolean;
  require2fa?: boolean;
}

interface AuthMeResponse {
  user: AuthUser | null;
  csrfToken: string | null;
}

interface AuthContextValue {
  user: AuthUser | null;
  isLoading: boolean;
  login: (
    email: string,
    password: string,
    opts?: { totpCode?: string; recoveryCode?: string },
  ) => Promise<AuthUser | null>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: async () => {
      try {
        const res = await apiFetch<AuthMeResponse>('/api/v1/auth/me');
        setCsrfToken(res.csrfToken);
        return res;
      } catch {
        setCsrfToken(null);
        return { user: null, csrfToken: null };
      }
    },
    retry: false,
    staleTime: 60_000,
  });

  const loginMutation = useMutation({
    mutationFn: async (vars: {
      email: string;
      password: string;
      totpCode?: string;
      recoveryCode?: string;
    }) => {
      const res = await apiFetch<AuthMeResponse>('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify(vars),
      });
      setCsrfToken(res.csrfToken);
      return res;
    },
    onSuccess: (res) => {
      queryClient.setQueryData(['auth', 'me'], res);
    },
  });

  const logoutMutation = useMutation({
    mutationFn: async () => {
      await apiFetch('/api/v1/auth/logout', { method: 'POST' });
    },
    onSettled: () => {
      setCsrfToken(null);
      queryClient.setQueryData(['auth', 'me'], { user: null, csrfToken: null });
      queryClient.clear();
    },
  });

  return (
    <AuthContext.Provider
      value={{
        user: data?.user ?? null,
        isLoading,
        login: async (email, password, opts) => {
          const res = await loginMutation.mutateAsync({ email, password, ...opts });
          return res.user;
        },
        logout: async () => {
          await logoutMutation.mutateAsync();
        },
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
