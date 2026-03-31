"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { Plus, FolderOpen, Clock, CheckCircle, AlertCircle, Loader2 } from "lucide-react";

const statusConfig: Record<string, { icon: any; color: string; label: string }> = {
  CREATED: { icon: FolderOpen, color: "text-muted-foreground", label: "Created" },
  UPLOADING: { icon: Loader2, color: "text-purple-500", label: "Uploading" },
  PARSING: { icon: Loader2, color: "text-purple-500", label: "Parsing" },
  ANALYZING: { icon: Loader2, color: "text-yellow-500", label: "Analyzing" },
  ANALYZED: { icon: CheckCircle, color: "text-yellow-600", label: "Analyzed" },
  AWAITING_REVIEW: { icon: Clock, color: "text-orange-500", label: "Awaiting Review" },
  TRANSFORMING: { icon: Loader2, color: "text-purple-500", label: "Transforming" },
  DOCUMENTING: { icon: Loader2, color: "text-purple-500", label: "Documenting" },
  DOCUMENTED: { icon: CheckCircle, color: "text-green-500", label: "Documented" },
  COMPLETED: { icon: CheckCircle, color: "text-green-500", label: "Completed" },
  FAILED: { icon: AlertCircle, color: "text-destructive", label: "Failed" },
};

export default function ProjectsPage() {
  const { data, isLoading } = useQuery({
    queryKey: ["projects"],
    queryFn: () => api.getProjects(),
    refetchOnMount: "always",
  });

  return (
    <div className="max-w-6xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold">Projects</h1>
        <Link
          href="/projects/new"
          className="inline-flex items-center gap-2 bg-primary text-primary-foreground px-4 py-2 rounded-md text-sm font-medium hover:bg-primary/90"
        >
          <Plus className="w-4 h-4" /> New Project
        </Link>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center py-20">
          <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
        </div>
      ) : !data?.projects?.length ? (
        <div className="text-center py-20 text-muted-foreground">
          <FolderOpen className="w-12 h-12 mx-auto mb-4 opacity-50" />
          <p>No projects yet. Create your first transformation project.</p>
        </div>
      ) : (
        <div className="grid gap-4">
          {data.projects.map((project: any) => {
            const status = statusConfig[project.status] || statusConfig.CREATED;
            const Icon = status.icon;

            return (
              <Link
                key={project.id}
                href={`/projects/${project.id}`}
                className="block rounded-lg border bg-card p-5 hover:border-primary/50 transition-colors"
              >
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="font-semibold text-lg">{project.name}</h3>
                    <p className="text-sm text-muted-foreground mt-1">
                      {project.sourceLanguage || "Detection pending"} →{" "}
                      {project.targetLanguage || "Not configured"}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Icon className={`w-4 h-4 ${status.color} ${project.status.includes("ING") ? "animate-spin" : ""}`} />
                    <span className={`text-sm font-medium ${status.color}`}>{status.label}</span>
                  </div>
                </div>
                <div className="flex gap-6 mt-3 text-xs text-muted-foreground">
                  <span>{project.totalFiles} files</span>
                  <span>{project.totalLoc.toLocaleString()} LOC</span>
                  <span>{new Date(project.createdAt).toLocaleDateString()}</span>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
