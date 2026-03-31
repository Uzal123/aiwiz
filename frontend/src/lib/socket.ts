import { io, Socket } from "socket.io-client";

const WS_URL = process.env.NEXT_PUBLIC_WS_URL || "ws://localhost:3001";

let socket: Socket | null = null;

export function getSocket(): Socket {
  if (!socket) {
    socket = io(WS_URL, {
      autoConnect: false,
      transports: ["websocket"],
    });
  }
  return socket;
}

export function connectSocket(): void {
  const s = getSocket();
  if (!s.connected) s.connect();
}

export function disconnectSocket(): void {
  if (socket?.connected) socket.disconnect();
}

export function joinProject(projectId: string): void {
  getSocket().emit("join:project", projectId);
}

export function leaveProject(projectId: string): void {
  getSocket().emit("leave:project", projectId);
}

export function onProjectStatus(callback: (data: any) => void): () => void {
  const s = getSocket();
  s.on("project:status", callback);
  return () => s.off("project:status", callback);
}

export function onFileStatus(callback: (data: any) => void): () => void {
  const s = getSocket();
  s.on("file:status", callback);
  return () => s.off("file:status", callback);
}
