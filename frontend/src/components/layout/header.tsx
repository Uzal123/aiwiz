"use client";

import { Bell, User } from "lucide-react";
import { useAuthStore } from "@/stores/auth-store";

export function Header() {
  const user = useAuthStore((s) => s.user);

  return (
    <header className="h-14 border-b bg-card flex items-center justify-between px-6">
      <div />
      <div className="flex items-center gap-4">
        <button className="p-2 rounded-md hover:bg-muted transition-colors">
          <Bell className="w-4 h-4 text-muted-foreground" />
        </button>
        <div className="flex items-center gap-2 text-sm">
          <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center">
            <User className="w-4 h-4 text-primary" />
          </div>
          <span className="font-medium">{user?.name || "Guest"}</span>
        </div>
      </div>
    </header>
  );
}
