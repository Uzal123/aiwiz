"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useAuthStore } from "@/stores/auth-store";
import { api } from "@/lib/api";

const PUBLIC_PATHS = ["/login"];

export function AuthGuard({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { token, user, loadUser } = useAuthStore();
  const [hydrated, setHydrated] = useState(false);

  // Sync persisted token to ApiClient on mount/hydration
  useEffect(() => {
    const unsub = useAuthStore.persist.onFinishHydration(() => {
      const state = useAuthStore.getState();
      if (state.token) {
        api.setToken(state.token);
      }
      setHydrated(true);
    });

    // If already hydrated (fast path)
    if ((useAuthStore.persist as any).hasHydrated?.()) {
      const state = useAuthStore.getState();
      if (state.token) {
        api.setToken(state.token);
      }
      setHydrated(true);
    }

    return unsub;
  }, []);

  // Redirect logic after hydration
  useEffect(() => {
    if (!hydrated) return;

    const isPublic = PUBLIC_PATHS.some((p) => pathname.startsWith(p));

    if (!token && !isPublic) {
      router.replace("/login");
    } else if (token && isPublic) {
      router.replace("/");
    }
  }, [hydrated, token, pathname, router]);

  // Load user profile if we have token but no user
  useEffect(() => {
    if (hydrated && token && !user) {
      loadUser();
    }
  }, [hydrated, token, user, loadUser]);

  if (!hydrated) {
    return (
      <div className="flex items-center justify-center h-screen">
        <div className="text-muted-foreground text-sm">Loading...</div>
      </div>
    );
  }

  const isPublic = PUBLIC_PATHS.some((p) => pathname.startsWith(p));
  if (!token && !isPublic) return null;

  return <>{children}</>;
}
