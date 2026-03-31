import { create } from "zustand";

interface ProjectState {
  activeProjectId: string | null;
  transformProgress: Record<string, { status: string; progress: number; message?: string }>;
  setActiveProject: (id: string | null) => void;
  updateProgress: (projectId: string, data: { status: string; progress: number; message?: string }) => void;
}

export const useProjectStore = create<ProjectState>((set) => ({
  activeProjectId: null,
  transformProgress: {},

  setActiveProject: (id) => set({ activeProjectId: id }),

  updateProgress: (projectId, data) =>
    set((state) => ({
      transformProgress: { ...state.transformProgress, [projectId]: data },
    })),
}));
