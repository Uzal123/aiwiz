const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api";

class ApiClient {
  private token: string | null = null;

  setToken(token: string | null) {
    this.token = token;
  }

  private async request<T>(path: string, options: RequestInit = {}): Promise<T> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(options.headers as Record<string, string>),
    };

    if (this.token) {
      headers["Authorization"] = `Bearer ${this.token}`;
    }

    const res = await fetch(`${API_URL}${path}`, { ...options, headers });

    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(body.error || `HTTP ${res.status}`);
    }

    return res.json();
  }

  // Auth
  async login(email: string, password: string) {
    return this.request<{ user: any; token: string }>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
  }

  async register(email: string, password: string, name: string) {
    return this.request<{ user: any; token: string }>("/auth/register", {
      method: "POST",
      body: JSON.stringify({ email, password, name }),
    });
  }

  async getMe() {
    return this.request<{ user: any }>("/auth/me");
  }

  // Projects
  async getProjects(page = 1, limit = 20) {
    return this.request<{ projects: any[]; total: number }>(`/projects?page=${page}&limit=${limit}`);
  }

  async getProject(id: string) {
    return this.request<{ project: any }>(`/projects/${id}`);
  }

  async createProject(data: any) {
    return this.request<{ project: any }>("/projects", {
      method: "POST",
      body: JSON.stringify(data),
    });
  }

  async updateProject(id: string, data: any) {
    return this.request<{ project: any }>(`/projects/${id}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  }

  async uploadSource(projectId: string, file: File) {
    const formData = new FormData();
    formData.append("file", file);

    const headers: Record<string, string> = {};
    if (this.token) headers["Authorization"] = `Bearer ${this.token}`;

    const res = await fetch(`${API_URL}/projects/${projectId}/upload`, {
      method: "POST",
      headers,
      body: formData,
    });

    if (!res.ok) throw new Error("Upload failed");
    return res.json();
  }

  // Files
  async getProjectFiles(projectId: string, page = 1, limit = 50) {
    return this.request<{ files: any[]; total: number }>(
      `/files/project/${projectId}?page=${page}&limit=${limit}`
    );
  }

  async getLanguageBreakdown(projectId: string) {
    return this.request<{ languages: any[] }>(`/files/project/${projectId}/languages`);
  }

  async getOutputFiles(projectId: string) {
    return this.request<{ files: any[]; total: number }>(`/files/project/${projectId}/outputs`);
  }

  async getFileSourceContent(fileId: string) {
    return this.request<{ content: string; path: string; language: string }>(`/files/${fileId}/source/content`);
  }

  async getFileOutputContent(fileId: string) {
    return this.request<{ content: string; path: string; language: string }>(`/files/${fileId}/output/content`);
  }

  // Transform
  async startTransformation(projectId: string, config: any) {
    return this.request<{ message: string }>(`/transform/${projectId}/start`, {
      method: "POST",
      body: JSON.stringify(config),
    });
  }

  async getTransformStatus(projectId: string) {
    return this.request<{ project: any; agentRuns: any[]; failedFiles: any[]; reviewGates: any[] }>(`/transform/${projectId}/status`);
  }

  async getTransformLogs(projectId: string, limit = 100) {
    return this.request<{ logs: any[] }>(`/transform/${projectId}/logs?limit=${limit}`);
  }

  async retryPipeline(projectId: string) {
    return this.request<{ message: string }>(`/transform/${projectId}/retry`, { method: "POST" });
  }

  async approveReview(projectId: string, feedback?: string) {
    return this.request<{ message: string }>(`/transform/${projectId}/approve`, {
      method: "POST",
      body: JSON.stringify({ feedback: feedback || "" }),
    });
  }

  async rejectReview(projectId: string, feedback?: string) {
    return this.request<{ message: string }>(`/transform/${projectId}/reject`, {
      method: "POST",
      body: JSON.stringify({ feedback: feedback || "" }),
    });
  }

  // Documentation
  async documentProject(projectId: string, documentTarget: "source" | "output" = "source") {
    return this.request<{ message: string; projectId: string; documentTarget: string }>(`/transform/${projectId}/document`, {
      method: "POST",
      body: JSON.stringify({ documentTarget }),
    });
  }

  async convertProject(projectId: string, config: { targetLanguage: string; targetVersion?: string; targetFramework?: string; archStyle?: string }) {
    return this.request<{ message: string; projectId: string }>(`/transform/${projectId}/convert`, {
      method: "POST",
      body: JSON.stringify(config),
    });
  }

  async getDocFiles(projectId: string, target: "source" | "output" = "source") {
    return this.request<{ files: any[]; total: number }>(`/files/project/${projectId}/docs?target=${target}`);
  }

  async getDocContent(fileId: string) {
    return this.request<{ content: string; path: string; filename: string }>(`/files/${fileId}/doc/content`);
  }

  // Reviews
  async getReviewGates(projectId: string) {
    return this.request<{ gates: any[] }>(`/reviews/project/${projectId}`);
  }

  async submitReview(gateId: string, status: string, feedback?: string) {
    return this.request<{ gate: any }>(`/reviews/${gateId}/decide`, {
      method: "POST",
      body: JSON.stringify({ status, feedback }),
    });
  }

  // Reports
  async getReports(projectId: string) {
    return this.request<{ reports: any[] }>(`/reports/project/${projectId}`);
  }

  async getReport(id: string) {
    return this.request<{ report: any }>(`/reports/${id}`);
  }

  async deleteProject(id: string) {
    return this.request<{ message: string }>(`/projects/${id}`, { method: "DELETE" });
  }

  async downloadProject(id: string): Promise<void> {
    const headers: Record<string, string> = {};
    if (this.token) headers["Authorization"] = `Bearer ${this.token}`;

    const res = await fetch(`${API_URL}/projects/${id}/download`, { headers });
    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(body.error || `HTTP ${res.status}`);
    }

    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const disposition = res.headers.get("Content-Disposition") || "";
    const match = disposition.match(/filename="?([^"]+)"?/);
    a.download = match?.[1] || "transformed-project.zip";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
}

export const api = new ApiClient();
