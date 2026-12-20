/** Auth queries (SPEC appendix B "Auth"): the current user and the setup status. */
import { useQuery } from "@tanstack/react-query";
import { ApiError, api } from "../lib/api";
import type { Me } from "../lib/types";

export interface AuthStatus {
  setup_required: boolean;
}

/** The logged-in user, or `null` when logged out (a 401 is not an error here). */
export function useMe() {
  return useQuery({
    queryKey: ["me"],
    queryFn: async () => {
      try {
        return await api.get<Me>("/api/auth/me");
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
      }
    },
  });
}

export function useAuthStatus() {
  return useQuery({
    queryKey: ["auth-status"],
    queryFn: () => api.get<AuthStatus>("/api/auth/status"),
  });
}