"use client";

import { useParams, useRouter } from "next/navigation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, useRef } from "react";
import { api } from "@/lib/api";
import { joinProject, leaveProject, onProjectStatus, connectSocket } from "@/lib/socket";
import { useProjectStore } from "@/stores/project-store";
import {
  FileCode,
  GitCompare,
  FileCheck,
  FileText,
  Loader2,
  CheckCircle,
  AlertCircle,
  Clock,
  Trash2,
  Upload,
  Activity,
  Download,
  RotateCcw,
  ShieldCheck,
  ShieldX,
  ChevronDown,
  ChevronRight,
  Bug,
  BarChart3,
  Zap,
  Eye,
  BookOpen,
  ArrowUpCircle,
  MoreVertical,
  MessageSquare,
  Play,
  Settings,
} from "lucide-react";
import Link from "next/link";

// ══════════════════ AGENT PLAN DEFINITIONS ══════════════════
const CONVERSION_PLAN_STEPS = [
  { agent: "Compatibility", desc: "Checks compatibility between source and target — identifies breaking changes, deprecated APIs, and migration paths.", icon: "🔍" },
  { agent: "Convertor", desc: "Transforms each source file to the target language/framework — preserves business logic and adapts patterns.", icon: "🔄" },
  { agent: "Modulizer", desc: "Optimizes module structure — splits monoliths, resolves circular dependencies, applies target architecture patterns.", icon: "📦" },
  { agent: "Reporting", desc: "Generates a full migration report — coverage stats, risk assessment, manual review items.", icon: "📊" },
];

const DOCUMENTATION_PLAN_STEPS = [
  { agent: "Documentation", desc: "Analyzes each file and generates Markdown documentation with code explanations, UML diagrams (Mermaid), and an executive summary.", icon: "📝" },
];

// ══════════════════ MAIN PAGE ══════════════════
export default function ProjectDetailPage() {
  const params = useParams();
  const router = useRouter();
  const queryClient = useQueryClient();
  const projectId = params.id as string;
  const updateProgress = useProjectStore((s) => s.updateProgress);
  const progress = useProjectStore((s) => s.transformProgress[projectId]);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [activeTab, setActiveTab] = useState<"activity" | "reports" | "errors" | "docs">("activity");
  const [expandedReport, setExpandedReport] = useState<string | null>(null);
  const [reviewFeedback, setReviewFeedback] = useState("");
  const [expandedActivity, setExpandedActivity] = useState<number | null>(null);
  const [showActionMenu, setShowActionMenu] = useState(false);
  const [docTarget, setDocTarget] = useState<"source" | "output">("source");

  // Plan modals
  const [showConvertPlan, setShowConvertPlan] = useState(false);
  const [showDocPlan, setShowDocPlan] = useState(false);
  const [planDocTarget, setPlanDocTarget] = useState<"source" | "output">("source");
  const [convertConfig, setConvertConfig] = useState({
    targetLanguage: "", targetVersion: "", targetFramework: "", archStyle: "monolith",
  });

  // Review JSON viewer
  const [expandedReviewRun, setExpandedReviewRun] = useState<string | null>(null);

  const { data: projectData, isLoading } = useQuery({
    queryKey: ["project", projectId],
    queryFn: () => api.getProject(projectId),
    refetchInterval: 5000,
  });

  const { data: filesData } = useQuery({
    queryKey: ["project-files", projectId],
    queryFn: () => api.getProjectFiles(projectId),
    enabled: !!projectData,
    refetchInterval: 10000,
  });

  const { data: statusData } = useQuery({
    queryKey: ["transform-status", projectId],
    queryFn: () => api.getTransformStatus(projectId),
    enabled: !!projectData && !["CREATED"].includes(projectData?.project?.status),
    refetchInterval: 5000,
  });

  const { data: reportsData } = useQuery({
    queryKey: ["project-reports", projectId],
    queryFn: () => api.getReports(projectId),
    enabled: !!projectData && ["COMPLETED", "DOCUMENTED"].includes(projectData?.project?.status),
  });

  const { data: docFilesData } = useQuery({
    queryKey: ["project-docs", projectId, docTarget],
    queryFn: () => api.getDocFiles(projectId, docTarget),
    enabled: !!projectData && ["COMPLETED", "DOCUMENTED"].includes(projectData?.project?.status),
  });

  const deleteMutation = useMutation({
    mutationFn: () => api.deleteProject(projectId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["projects"] });
      router.push("/projects");
    },
  });

  const uploadMutation = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error("No file selected");
      return api.uploadSource(projectId, file);
    },
    onSuccess: () => {
      setFile(null);
      queryClient.invalidateQueries({ queryKey: ["project", projectId] });
      queryClient.invalidateQueries({ queryKey: ["project-files", projectId] });
    },
  });

  const downloadMutation = useMutation({
    mutationFn: () => api.downloadProject(projectId),
  });

  const retryMutation = useMutation({
    mutationFn: () => api.retryPipeline(projectId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["project", projectId] });
      queryClient.invalidateQueries({ queryKey: ["transform-status", projectId] });
    },
  });

  const approveMutation = useMutation({
    mutationFn: () => api.approveReview(projectId, reviewFeedback),
    onSuccess: () => {
      setReviewFeedback("");
      queryClient.invalidateQueries({ queryKey: ["project", projectId] });
      queryClient.invalidateQueries({ queryKey: ["transform-status", projectId] });
    },
  });

  const rejectMutation = useMutation({
    mutationFn: () => api.rejectReview(projectId, reviewFeedback),
    onSuccess: () => {
      setReviewFeedback("");
      queryClient.invalidateQueries({ queryKey: ["project", projectId] });
      queryClient.invalidateQueries({ queryKey: ["transform-status", projectId] });
    },
  });

  const documentMutation = useMutation({
    mutationFn: (target: "source" | "output") => api.documentProject(projectId, target),
    onSuccess: () => {
      setShowDocPlan(false);
      queryClient.invalidateQueries({ queryKey: ["project", projectId] });
      queryClient.invalidateQueries({ queryKey: ["transform-status", projectId] });
    },
  });

  const convertMutation = useMutation({
    mutationFn: () => api.convertProject(projectId, convertConfig),
    onSuccess: () => {
      setShowConvertPlan(false);
      queryClient.invalidateQueries({ queryKey: ["project", projectId] });
      queryClient.invalidateQueries({ queryKey: ["transform-status", projectId] });
    },
  });

  // Real-time updates
  useEffect(() => {
    connectSocket();
    joinProject(projectId);

    const unsub = onProjectStatus((data) => {
      if (data.projectId === projectId) {
        updateProgress(projectId, data);
        queryClient.invalidateQueries({ queryKey: ["project", projectId] });
        queryClient.invalidateQueries({ queryKey: ["transform-status", projectId] });
      }
    });

    return () => {
      unsub();
      leaveProject(projectId);
    };
  }, [projectId, updateProgress, queryClient]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="w-6 h-6 animate-spin" />
      </div>
    );
  }

  const project = projectData?.project;
  if (!project) return <div>Project not found</div>;

  const parsedProgress = project.totalFiles > 0 ? (project.parsedFiles / project.totalFiles) * 100 : 0;
  const failedFiles = statusData?.failedFiles || [];
  const hasErrors = project.status === "FAILED" || failedFiles.length > 0;
  const activityLog = buildActivityLog(project, filesData?.files, statusData?.agentRuns);

  // Derived booleans for button visibility
  const isConverted = ["COMPLETED", "DOCUMENTED"].includes(project.status) && !!project.targetLanguage;
  const isDocumented = project.status === "DOCUMENTED";
  const isProcessing = ["PARSING", "ANALYZING", "TRANSFORMING", "DOCUMENTING"].includes(project.status);
  const canConvert = !isProcessing && project.status !== "AWAITING_REVIEW" && project.totalFiles > 0
    && ["ANALYZED", "COMPLETED", "DOCUMENTED", "FAILED"].includes(project.status);
  const canDocument = !isProcessing && project.status !== "AWAITING_REVIEW" && project.totalFiles > 0
    && ["ANALYZED", "COMPLETED", "DOCUMENTED", "FAILED"].includes(project.status);
  const canDownload = isConverted;

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <h1 className="text-2xl font-bold">{project.name}</h1>
          <StatusBadge status={project.status} />
        </div>
        <div className="flex items-center gap-2">
          {/* View Code — only if we have converted output */}
          {isConverted && (
            <Link
              href={`/projects/${projectId}/viewer`}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-purple-600 text-white rounded text-sm font-medium hover:bg-purple-700"
            >
              <Eye className="w-4 h-4" />
              View Code
            </Link>
          )}
          {project.status === "FAILED" && (
            <button
              onClick={() => retryMutation.mutate()}
              disabled={retryMutation.isPending}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-orange-600 text-white rounded text-sm font-medium disabled:opacity-50"
            >
              {retryMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />}
              Retry
            </button>
          )}

          {/* Three-dots menu */}
          <div className="relative">
            <button
              onClick={() => setShowActionMenu(!showActionMenu)}
              className="p-2 rounded hover:bg-muted text-muted-foreground"
            >
              <MoreVertical className="w-5 h-5" />
            </button>
            {showActionMenu && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setShowActionMenu(false)} />
                <div className="absolute right-0 top-full mt-1 z-50 w-56 bg-card border rounded-lg shadow-lg py-1">
                  {/* Convert / Upgrade — show when conversion hasn't been done yet */}
                  {canConvert && !isConverted && (
                    <button
                      onClick={() => { setShowConvertPlan(true); setShowActionMenu(false); }}
                      className="flex items-center gap-2 w-full text-left px-4 py-2 text-sm hover:bg-muted"
                    >
                      <ArrowUpCircle className="w-4 h-4" />
                      Convert / Upgrade
                    </button>
                  )}
                  {/* Re-convert — only if already converted */}
                  {isConverted && (
                    <button
                      onClick={() => { setShowConvertPlan(true); setShowActionMenu(false); }}
                      className="flex items-center gap-2 w-full text-left px-4 py-2 text-sm hover:bg-muted"
                    >
                      <ArrowUpCircle className="w-4 h-4" />
                      Re-convert / Change Target
                    </button>
                  )}
                  {/* Document Source — show when not yet documented */}
                  {canDocument && !isDocumented && (
                    <button
                      onClick={() => { setPlanDocTarget("source"); setShowDocPlan(true); setShowActionMenu(false); }}
                      className="flex items-center gap-2 w-full text-left px-4 py-2 text-sm hover:bg-muted"
                    >
                      <BookOpen className="w-4 h-4" />
                      Document Source
                    </button>
                  )}
                  {/* Document Output — only if converted and not already documented */}
                  {isConverted && !isDocumented && (
                    <button
                      onClick={() => { setPlanDocTarget("output"); setShowDocPlan(true); setShowActionMenu(false); }}
                      className="flex items-center gap-2 w-full text-left px-4 py-2 text-sm hover:bg-muted"
                    >
                      <BookOpen className="w-4 h-4" />
                      Document Output
                    </button>
                  )}
                  {/* View Documentation */}
                  {(isDocumented || docFilesData?.files?.length > 0) && (
                    <Link
                      href={`/projects/${projectId}/docs?target=${docTarget}`}
                      onClick={() => setShowActionMenu(false)}
                      className="flex items-center gap-2 w-full text-left px-4 py-2 text-sm hover:bg-muted"
                    >
                      <Eye className="w-4 h-4" />
                      View Documentation
                    </Link>
                  )}
                  {/* Download Output */}
                  {canDownload && (
                    <button
                      onClick={() => { downloadMutation.mutate(); setShowActionMenu(false); }}
                      disabled={downloadMutation.isPending}
                      className="flex items-center gap-2 w-full text-left px-4 py-2 text-sm hover:bg-muted disabled:opacity-50"
                    >
                      <Download className="w-4 h-4" />
                      Download Output
                    </button>
                  )}
                  <div className="border-t my-1" />
                  {showDeleteConfirm ? (
                    <div className="flex items-center gap-2 px-4 py-2">
                      <span className="text-sm text-destructive">Delete?</span>
                      <button
                        onClick={() => { deleteMutation.mutate(); setShowActionMenu(false); }}
                        className="px-2 py-0.5 bg-destructive text-destructive-foreground rounded text-xs"
                      >
                        Yes
                      </button>
                      <button
                        onClick={() => setShowDeleteConfirm(false)}
                        className="px-2 py-0.5 border rounded text-xs"
                      >
                        No
                      </button>
                    </div>
                  ) : (
                    <button
                      onClick={() => setShowDeleteConfirm(true)}
                      className="flex items-center gap-2 w-full text-left px-4 py-2 text-sm text-destructive hover:bg-muted"
                    >
                      <Trash2 className="w-4 h-4" />
                      Delete Project
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      <p className="text-sm text-muted-foreground -mt-4">
        {project.sourceLanguage || "No source uploaded"}
        {project.targetLanguage ? ` → ${project.targetLanguage}${project.targetVersion ? ` ${project.targetVersion}` : ""}${project.targetFramework ? ` (${project.targetFramework})` : ""}` : ""}
      </p>

      {downloadMutation.isError && (
        <p className="text-sm text-destructive">
          Download failed: {(downloadMutation.error as Error).message}
        </p>
      )}

      {/* ═══════════ Convert Plan Modal ═══════════ */}
      {showConvertPlan && (
        <PlanModal
          title="Conversion / Upgrade Plan"
          description="Configure your target and review the execution plan before starting."
          steps={CONVERSION_PLAN_STEPS}
          sourceInfo={`${project.sourceLanguage || "Unknown"} • ${project.totalFiles} files • ${project.totalLoc?.toLocaleString()} LOC`}
          onCancel={() => setShowConvertPlan(false)}
          onConfirm={() => convertMutation.mutate()}
          confirmLabel={convertMutation.isPending ? "Starting..." : "Start Conversion"}
          confirmDisabled={!convertConfig.targetLanguage || convertMutation.isPending}
          error={convertMutation.isError ? (convertMutation.error as Error).message : undefined}
        >
          <div className="space-y-4 mb-6">
            <div>
              <label className="block text-sm font-medium mb-2">Target Language &amp; Framework</label>
              <div className="grid grid-cols-2 gap-2">
                {[
                  { label: "Java 17 (Spring Boot)", language: "Java", version: "17", framework: "Spring Boot" },
                  { label: "Java 21 (Spring Boot)", language: "Java", version: "21", framework: "Spring Boot" },
                  { label: "Python 3.12 (FastAPI)", language: "Python", version: "3.12", framework: "FastAPI" },
                  { label: "Python 3.12 (Django)", language: "Python", version: "3.12", framework: "Django" },
                  { label: "TypeScript (Express)", language: "TypeScript", version: "5", framework: "Express" },
                  { label: "Go 1.22", language: "Go", version: "1.22", framework: "" },
                  { label: "C# (.NET 8)", language: "C#", version: "8", framework: ".NET" },
                  { label: "Kotlin (Spring Boot)", language: "Kotlin", version: "1.9", framework: "Spring Boot" },
                  { label: "Rust", language: "Rust", version: "1.77", framework: "" },
                ].map((opt) => (
                  <button
                    key={opt.label}
                    onClick={() => setConvertConfig({ ...convertConfig, targetLanguage: opt.language, targetVersion: opt.version, targetFramework: opt.framework })}
                    className={`text-left p-2 rounded-lg border text-xs transition-colors ${
                      convertConfig.targetLanguage === opt.language && convertConfig.targetVersion === opt.version
                        ? "border-primary bg-primary/10 font-medium"
                        : "hover:border-primary/50"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium mb-2">Architecture</label>
              <div className="grid grid-cols-3 gap-2">
                {["monolith", "microservices", "serverless"].map((arch) => (
                  <button
                    key={arch}
                    onClick={() => setConvertConfig({ ...convertConfig, archStyle: arch })}
                    className={`text-xs p-2 rounded-lg border capitalize transition-colors ${
                      convertConfig.archStyle === arch ? "border-primary bg-primary/10 font-medium" : "hover:border-primary/50"
                    }`}
                  >
                    {arch}
                  </button>
                ))}
              </div>
            </div>

            {convertConfig.targetLanguage && (
              <div className="rounded-lg border bg-muted/30 p-3 text-xs">
                <span className="font-medium">Target: </span>
                {convertConfig.targetLanguage} {convertConfig.targetVersion}
                {convertConfig.targetFramework ? ` (${convertConfig.targetFramework})` : ""}
                {" • "}{convertConfig.archStyle}
              </div>
            )}
          </div>
        </PlanModal>
      )}

      {/* ═══════════ Document Plan Modal ═══════════ */}
      {showDocPlan && (
        <PlanModal
          title={`Documentation Plan — ${planDocTarget === "source" ? "Source Code" : "Transformed Output"}`}
          description={`Generate comprehensive documentation for your ${planDocTarget} code including Markdown files, UML diagrams, and an executive summary.`}
          steps={DOCUMENTATION_PLAN_STEPS}
          sourceInfo={`${project.sourceLanguage || "Unknown"} • ${project.totalFiles} files • ${planDocTarget === "source" ? "source code" : "transformed output"}`}
          onCancel={() => setShowDocPlan(false)}
          onConfirm={() => documentMutation.mutate(planDocTarget)}
          confirmLabel={documentMutation.isPending ? "Starting..." : "Start Documentation"}
          confirmDisabled={documentMutation.isPending}
          error={documentMutation.isError ? (documentMutation.error as Error).message : undefined}
        />
      )}

      {/* ═══════════ Review Gate — Human-in-the-loop ═══════════ */}
      {project.status === "AWAITING_REVIEW" && (
        <div className="rounded-lg border-2 border-orange-400 bg-orange-50 dark:bg-orange-950/30 p-6">
          <h3 className="font-semibold text-lg mb-2 flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-orange-600" />
            Review Gate — Your Approval Required
          </h3>
          <p className="text-sm text-muted-foreground mb-4">
            The AI has completed analysis and compatibility checks. Review the findings below, then approve to proceed with code transformation or reject to stop.
          </p>

          {/* JSON review panels for each completed agent run */}
          {statusData?.agentRuns && (
            <div className="mb-4 space-y-2">
              {statusData.agentRuns
                .filter((r: any) => ["ANALYSIS", "COMPATIBILITY"].includes(r.agentType) && r.status === "COMPLETED" && r.output)
                .map((run: any) => (
                  <div key={run.id} className="rounded border bg-card overflow-hidden">
                    <button
                      onClick={() => setExpandedReviewRun(expandedReviewRun === run.id ? null : run.id)}
                      className="flex items-center justify-between w-full px-4 py-3 text-sm font-medium hover:bg-muted/50"
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-xs bg-purple-100 dark:bg-purple-900/30 text-purple-700 dark:text-purple-300 px-2 py-0.5 rounded-full">{run.agentType}</span>
                        <span>{run.agentType === "ANALYSIS" ? "Analysis Results" : "Compatibility Report"}</span>
                        {run.tokensUsed && <span className="text-xs text-muted-foreground">({run.tokensUsed.toLocaleString()} tokens)</span>}
                      </div>
                      {expandedReviewRun === run.id ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                    </button>
                    {expandedReviewRun === run.id && (
                      <div className="px-4 pb-4 border-t">
                        <pre className="text-xs bg-muted p-3 rounded overflow-x-auto max-h-72 overflow-y-auto mt-3 whitespace-pre-wrap">
                          {JSON.stringify(run.output, null, 2)}
                        </pre>
                      </div>
                    )}
                  </div>
                ))}

              {/* Review gate summary */}
              {statusData?.reviewGates?.[0]?.summary && (
                <div className="rounded border bg-card p-4">
                  <h4 className="text-sm font-medium mb-2">Gate Summary</h4>
                  <pre className="text-xs bg-muted p-3 rounded overflow-x-auto max-h-48 overflow-y-auto whitespace-pre-wrap">
                    {JSON.stringify(statusData.reviewGates[0].summary, null, 2)}
                  </pre>
                </div>
              )}
            </div>
          )}

          {/* Comment input for LLM feedback */}
          <div className="mb-4">
            <label className="flex items-center gap-1.5 text-sm font-medium mb-2">
              <MessageSquare className="w-4 h-4" />
              Comments for AI (optional)
            </label>
            <textarea
              value={reviewFeedback}
              onChange={(e) => setReviewFeedback(e.target.value)}
              placeholder="Add specific instructions, corrections, or context for the AI before proceeding (e.g. 'Preserve the existing logging framework', 'Use repository pattern for data access')..."
              className="w-full p-3 border rounded-lg text-sm bg-background resize-none"
              rows={3}
            />
            <p className="text-xs text-muted-foreground mt-1">
              Your comments will be passed to the transformation agents as additional context.
            </p>
          </div>

          <div className="flex gap-3">
            <button
              onClick={() => approveMutation.mutate()}
              disabled={approveMutation.isPending || rejectMutation.isPending}
              className="flex items-center gap-1.5 px-4 py-2 bg-green-600 text-white rounded text-sm font-medium disabled:opacity-50"
            >
              {approveMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
              Approve &amp; Transform
            </button>
            <button
              onClick={() => rejectMutation.mutate()}
              disabled={approveMutation.isPending || rejectMutation.isPending}
              className="flex items-center gap-1.5 px-4 py-2 bg-red-600 text-white rounded text-sm font-medium disabled:opacity-50"
            >
              {rejectMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldX className="w-4 h-4" />}
              Reject
            </button>
          </div>
        </div>
      )}

      {/* ═══════════ Recommendations — after analysis ═══════════ */}
      {project.status === "ANALYZED" && (
        <div className="rounded-lg border-2 border-emerald-400 bg-emerald-50 dark:bg-emerald-950/30 p-6">
          <h3 className="font-semibold text-lg mb-1 flex items-center gap-2">
            <CheckCircle className="w-5 h-5 text-emerald-600" />
            Analysis Complete
          </h3>
          <p className="text-sm text-muted-foreground mb-4">
            Your <strong>{project.sourceLanguage}</strong> project has been analyzed.
            {" "}{project.totalFiles} files, {project.totalLoc?.toLocaleString()} lines of code.
            Choose an action below to continue.
          </p>

          {/* Analysis highlights */}
          {(() => {
            const analysisRun = statusData?.agentRuns?.find((r: any) => r.agentType === "ANALYSIS" && r.status === "COMPLETED");
            const analysis = analysisRun?.output;
            if (!analysis) return null;
            return (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
                <div className="bg-white dark:bg-gray-900 rounded-lg p-3 border">
                  <div className="text-xs text-muted-foreground">Complexity</div>
                  <div className="text-lg font-bold">{analysis.complexity_score?.toFixed?.(1) ?? "N/A"}/10</div>
                </div>
                <div className="bg-white dark:bg-gray-900 rounded-lg p-3 border">
                  <div className="text-xs text-muted-foreground">Domain</div>
                  <div className="text-sm font-medium truncate">{analysis.domain?.primary || "General"}</div>
                </div>
                <div className="bg-white dark:bg-gray-900 rounded-lg p-3 border">
                  <div className="text-xs text-muted-foreground">Business Rules</div>
                  <div className="text-lg font-bold">{analysis.business_rules?.length ?? 0}</div>
                </div>
                <div className="bg-white dark:bg-gray-900 rounded-lg p-3 border">
                  <div className="text-xs text-muted-foreground">Version</div>
                  <div className="text-sm font-medium">{analysis.detected_version || "Unknown"}</div>
                </div>
              </div>
            );
          })()}

          {/* Recommendation cards — open plan modal instead of starting directly */}
          {project.recommendations && (project.recommendations as any[]).length > 0 && (
            <div>
              <h4 className="text-sm font-medium mb-3">Recommended Actions</h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {(project.recommendations as any[]).map((rec: any) => (
                  <div
                    key={rec.id}
                    className={`rounded-lg border p-4 transition-colors ${
                      rec.type === "upgrade"
                        ? "bg-amber-50 dark:bg-amber-950/20 border-amber-200 dark:border-amber-800 hover:border-amber-400"
                        : rec.type === "document"
                        ? "bg-purple-50 dark:bg-purple-950/20 border-purple-200 dark:border-purple-800 hover:border-purple-400"
                        : "bg-white dark:bg-gray-900 hover:border-purple-400"
                    }`}
                  >
                    <div className="flex items-center gap-2 mb-2">
                      {rec.type === "upgrade" ? (
                        <ArrowUpCircle className="w-4 h-4 text-amber-600 flex-shrink-0" />
                      ) : rec.type === "document" ? (
                        <BookOpen className="w-4 h-4 text-purple-600 flex-shrink-0" />
                      ) : (
                        <GitCompare className="w-4 h-4 text-purple-600 flex-shrink-0" />
                      )}
                      <span className="text-sm font-semibold">{rec.title}</span>
                    </div>
                    <p className="text-xs text-muted-foreground mb-3 line-clamp-2">{rec.description}</p>
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span
                          className={`text-xs px-2 py-0.5 rounded-full ${
                            rec.priority === "high"
                              ? "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300"
                              : rec.priority === "medium"
                              ? "bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-300"
                              : "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300"
                          }`}
                        >
                          {rec.priority}
                        </span>
                        <span className="text-xs text-muted-foreground">Effort: {rec.effort}</span>
                      </div>
                      <button
                        onClick={() => {
                          if (rec.type === "document") {
                            setPlanDocTarget("source");
                            setShowDocPlan(true);
                          } else {
                            setConvertConfig({
                              targetLanguage: rec.targetLanguage || "",
                              targetVersion: rec.targetVersion || "",
                              targetFramework: rec.targetFramework || "",
                              archStyle: "monolith",
                            });
                            setShowConvertPlan(true);
                          }
                        }}
                        className="text-xs px-3 py-1.5 bg-primary text-primary-foreground rounded-md font-medium hover:bg-primary/90"
                      >
                        View Plan
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ═══════════ Upload section ═══════════ */}
      {project.status === "CREATED" && project.totalFiles === 0 && (
        <div className="rounded-lg border bg-card p-6">
          <h3 className="font-semibold mb-3 flex items-center gap-2">
            <Upload className="w-5 h-5" /> Upload Source Code
          </h3>
          <p className="text-sm text-muted-foreground mb-4">
            Upload a .zip archive of your source code to begin analysis.
          </p>
          <div className="flex items-center gap-3">
            <input
              type="file"
              accept=".zip,.tar.gz,.tgz"
              onChange={(e) => setFile(e.target.files?.[0] || null)}
              className="text-sm"
            />
            <button
              onClick={() => uploadMutation.mutate()}
              disabled={!file || uploadMutation.isPending}
              className="px-4 py-2 bg-primary text-primary-foreground rounded text-sm font-medium disabled:opacity-50"
            >
              {uploadMutation.isPending ? "Uploading & Parsing..." : "Upload & Parse"}
            </button>
          </div>
          {uploadMutation.isError && (
            <p className="text-sm text-destructive mt-2">
              Error: {(uploadMutation.error as Error).message}
            </p>
          )}
        </div>
      )}

      {/* ═══════════ Progress ═══════════ */}
      {isProcessing && (
        <div className="rounded-lg border bg-card p-4">
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm font-medium">
              {progress?.message || `${project.status.toLowerCase()}...`}
            </span>
            <span className="text-sm text-muted-foreground">
              {Math.round(progress?.progress || parsedProgress)}%
            </span>
          </div>
          <div className="w-full h-2 bg-muted rounded-full overflow-hidden">
            <div
              className="h-full bg-primary rounded-full transition-all duration-500"
              style={{ width: `${progress?.progress || parsedProgress}%` }}
            />
          </div>
        </div>
      )}

      {/* ═══════════ Stats ═══════════ */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <StatCard icon={<FileCode className="w-5 h-5" />} label="Total Files" value={project.totalFiles} />
        <StatCard icon={<GitCompare className="w-5 h-5" />} label="Total LOC" value={project.totalLoc.toLocaleString()} />
        <StatCard
          icon={<FileCheck className="w-5 h-5" />}
          label="Parsed"
          value={`${project.parsedFiles}/${project.totalFiles}`}
        />
        <StatCard
          icon={<Zap className="w-5 h-5" />}
          label="Agent Runs"
          value={project._count?.agentRuns || 0}
        />
      </div>

      {/* ═══════════ Tabs ═══════════ */}
      <div className="rounded-lg border bg-card">
        <div className="flex border-b">
          <TabButton active={activeTab === "activity"} onClick={() => setActiveTab("activity")} icon={<Activity className="w-4 h-4" />} label="Activity Log" />
          <TabButton
            active={activeTab === "reports"}
            onClick={() => setActiveTab("reports")}
            icon={<BarChart3 className="w-4 h-4" />}
            label="Reports"
            count={reportsData?.reports?.length}
          />
          <TabButton
            active={activeTab === "docs"}
            onClick={() => setActiveTab("docs")}
            icon={<BookOpen className="w-4 h-4" />}
            label="Documentation"
            count={docFilesData?.total}
          />
          <TabButton
            active={activeTab === "errors"}
            onClick={() => setActiveTab("errors")}
            icon={<Bug className="w-4 h-4" />}
            label="Errors"
            count={hasErrors ? failedFiles.length || 1 : 0}
            alert={hasErrors}
          />
        </div>

        {/* Activity Tab */}
        {activeTab === "activity" && (
          <div className="divide-y max-h-[500px] overflow-y-auto">
            {activityLog.length === 0 ? (
              <div className="px-4 py-8 text-center text-sm text-muted-foreground">
                No activity yet. Upload source code to begin.
              </div>
            ) : (
              activityLog.map((entry, i) => (
                <div key={i} className="text-sm">
                  <button
                    onClick={() => entry.expandable ? setExpandedActivity(expandedActivity === i ? null : i) : undefined}
                    className={`flex items-start gap-3 px-4 py-3 w-full text-left ${entry.expandable ? "hover:bg-muted/50 cursor-pointer" : ""}`}
                  >
                    <div className={`mt-0.5 w-2 h-2 rounded-full flex-shrink-0 ${entry.color}`} />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        {entry.expandable && (
                          expandedActivity === i
                            ? <ChevronDown className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
                            : <ChevronRight className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
                        )}
                        <span className="font-medium">{entry.title}</span>
                      </div>
                      {entry.detail && (
                        <span className="text-muted-foreground text-xs block mt-0.5 ml-5">{entry.detail}</span>
                      )}
                    </div>
                    <span className="text-xs text-muted-foreground whitespace-nowrap">
                      {entry.time}
                    </span>
                  </button>
                  {expandedActivity === i && entry.output && (
                    <div className="px-4 pb-3 ml-9">
                      <div className="rounded border bg-muted/30 p-3 text-xs space-y-2">
                        {entry.agentType && (
                          <div className="flex items-center gap-4 text-muted-foreground">
                            <span>Agent: <strong className="text-foreground">{entry.agentType}</strong></span>
                            {entry.tokens && <span>Tokens: <strong className="text-foreground">{entry.tokens.toLocaleString()}</strong></span>}
                            {entry.model && <span>Model: <strong className="text-foreground">{entry.model}</strong></span>}
                            {entry.duration && <span>Duration: <strong className="text-foreground">{entry.duration}</strong></span>}
                          </div>
                        )}
                        <pre className="bg-muted p-3 rounded overflow-x-auto max-h-64 overflow-y-auto whitespace-pre-wrap text-xs">
                          {typeof entry.output === "string" ? entry.output : JSON.stringify(entry.output, null, 2)}
                        </pre>
                      </div>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {/* Reports Tab */}
        {activeTab === "reports" && (
          <div className="divide-y max-h-[500px] overflow-y-auto">
            {(!reportsData?.reports || reportsData.reports.length === 0) ? (
              <div className="px-4 py-8 text-center text-sm text-muted-foreground">
                {project.status === "COMPLETED"
                  ? "No reports generated yet."
                  : "Reports will appear here after transformation completes."}
              </div>
            ) : (
              reportsData.reports.map((report: any) => (
                <div key={report.id} className="px-4 py-3">
                  <button
                    onClick={() => setExpandedReport(expandedReport === report.id ? null : report.id)}
                    className="flex items-center gap-2 w-full text-left text-sm"
                  >
                    {expandedReport === report.id ? (
                      <ChevronDown className="w-4 h-4 text-muted-foreground" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-muted-foreground" />
                    )}
                    <FileText className="w-4 h-4 text-purple-500" />
                    <span className="font-medium">{report.title}</span>
                    <span className="text-xs text-muted-foreground ml-auto">{report.type}</span>
                  </button>
                  {expandedReport === report.id && (
                    <div className="mt-3 ml-6">
                      {report.content?.report_markdown ? (
                        <pre className="text-xs bg-muted p-4 rounded overflow-x-auto max-h-96 overflow-y-auto whitespace-pre-wrap">
                          {report.content.report_markdown}
                        </pre>
                      ) : (
                        <pre className="text-xs bg-muted p-4 rounded overflow-x-auto max-h-96 overflow-y-auto">
                          {JSON.stringify(report.content, null, 2)}
                        </pre>
                      )}
                      {report.content?.total_tokens_used && (
                        <p className="text-xs text-muted-foreground mt-2">
                          Model: {report.content.model_used} | Tokens: {report.content.total_tokens_used.toLocaleString()} | Generated: {report.content.generated_at}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {/* Documentation Tab */}
        {activeTab === "docs" && (
          <div className="max-h-[600px] overflow-y-auto">
            <div className="px-4 py-3 border-b flex items-center justify-between">
              <div className="flex items-center gap-3">
                <span className="text-sm font-medium">View docs for:</span>
                <button
                  onClick={() => setDocTarget("source")}
                  className={`text-xs px-3 py-1 rounded-full font-medium ${docTarget === "source" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:text-foreground"}`}
                >
                  Source Code
                </button>
                {isConverted && (
                  <button
                    onClick={() => setDocTarget("output")}
                    className={`text-xs px-3 py-1 rounded-full font-medium ${docTarget === "output" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:text-foreground"}`}
                  >
                    Transformed Output
                  </button>
                )}
              </div>
              {docFilesData?.files?.length > 0 && (
                <Link
                  href={`/projects/${projectId}/docs?target=${docTarget}`}
                  className="flex items-center gap-1 text-xs px-3 py-1 rounded-full font-medium bg-purple-100 dark:bg-purple-900/30 text-purple-700 dark:text-purple-300 hover:bg-purple-200 dark:hover:bg-purple-900/50"
                >
                  <Eye className="w-3 h-3" />
                  Open Full Viewer
                </Link>
              )}
            </div>

            {(!docFilesData?.files || docFilesData.files.length === 0) ? (
              <div className="px-4 py-8 text-center text-sm text-muted-foreground">
                <BookOpen className="w-8 h-8 mx-auto mb-2 opacity-40" />
                <p>No documentation generated yet.</p>
                <p className="text-xs mt-1">
                  Click &quot;Document Source&quot; or &quot;Document Output&quot; to generate.
                </p>
              </div>
            ) : (
              <div className="divide-y">
                {docFilesData.files.map((doc: any) => (
                  <DocFileItem key={doc.id} doc={doc} />
                ))}
              </div>
            )}
          </div>
        )}

        {/* Errors Tab */}
        {activeTab === "errors" && (
          <div className="divide-y max-h-80 overflow-y-auto">
            {!hasErrors ? (
              <div className="px-4 py-8 text-center text-sm text-muted-foreground">
                No errors. Pipeline is running smoothly.
              </div>
            ) : (
              <>
                {project.status === "FAILED" && (
                  <div className="px-4 py-3 bg-red-50 dark:bg-red-950/30">
                    <div className="flex items-center gap-2 text-sm font-medium text-red-700 dark:text-red-400">
                      <AlertCircle className="w-4 h-4" />
                      Pipeline Failed
                    </div>
                    <p className="text-sm text-muted-foreground mt-1">
                      {progress?.message || "The transformation pipeline encountered an error. Check agent runs below for details."}
                    </p>
                    {statusData?.agentRuns?.filter((r: any) => r.status === "FAILED").map((run: any) => (
                      <div key={run.id} className="mt-2 text-xs bg-red-100 dark:bg-red-900/30 p-2 rounded">
                        <span className="font-medium">Agent: {run.agentType}</span>
                        {run.errorMessage && <p className="mt-1 text-red-600 dark:text-red-300">{run.errorMessage}</p>}
                      </div>
                    ))}
                  </div>
                )}
                {failedFiles.map((f: any) => (
                  <div key={f.id} className="px-4 py-3 text-sm">
                    <div className="flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 text-red-500 flex-shrink-0" />
                      <span className="font-mono font-medium">{f.path}</span>
                    </div>
                    {f.errorMessage && (
                      <p className="text-xs text-red-600 dark:text-red-400 mt-1 ml-6">{f.errorMessage}</p>
                    )}
                  </div>
                ))}
              </>
            )}
          </div>
        )}
      </div>

      {/* ═══════════ Files ═══════════ */}
      {filesData?.files && filesData.files.length > 0 && (
        <div className="rounded-lg border bg-card">
          <div className="p-4 border-b">
            <h2 className="font-semibold">Source Files ({filesData.total})</h2>
          </div>
          <div className="divide-y max-h-96 overflow-y-auto">
            {filesData.files.map((file: any) => (
              <div key={file.id} className="flex items-center justify-between px-4 py-2 text-sm">
                <div className="flex items-center gap-2">
                  <FileCode className="w-4 h-4 text-muted-foreground" />
                  <span className="font-mono">{file.path}</span>
                </div>
                <div className="flex items-center gap-4 text-muted-foreground">
                  <span>{file.language || "unknown"}</span>
                  <span>{file.loc} LOC</span>
                  <StatusDot status={file.status} />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ═══════════ Agent Runs (Pipeline Steps) ═══════════ */}
      {statusData?.agentRuns && statusData.agentRuns.length > 0 && (
        <div className="rounded-lg border bg-card">
          <div className="p-4 border-b">
            <h2 className="font-semibold">Pipeline Steps</h2>
          </div>
          <div className="divide-y">
            {statusData.agentRuns.map((run: any) => (
              <div key={run.id} className="px-4 py-3 text-sm">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <StatusDot status={run.status} />
                    <span className="font-medium">{run.agentType}</span>
                    {run.modelUsed && (
                      <span className="text-xs text-muted-foreground bg-muted px-1.5 py-0.5 rounded">{run.modelUsed}</span>
                    )}
                  </div>
                  <div className="flex items-center gap-3 text-muted-foreground text-xs">
                    {run.tokensUsed && <span>{run.tokensUsed.toLocaleString()} tokens</span>}
                    {run.durationMs && <span>{(run.durationMs / 1000).toFixed(1)}s</span>}
                  </div>
                </div>
                {run.status === "FAILED" && run.errorMessage && (
                  <p className="text-xs text-red-500 mt-1 ml-4">{run.errorMessage}</p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ══════════════════ Plan Modal ══════════════════
function PlanModal({
  title,
  description,
  steps,
  sourceInfo,
  onCancel,
  onConfirm,
  confirmLabel,
  confirmDisabled,
  error,
  children,
}: {
  title: string;
  description: string;
  steps: Array<{ agent: string; desc: string; icon: string }>;
  sourceInfo: string;
  onCancel: () => void;
  onConfirm: () => void;
  confirmLabel: string;
  confirmDisabled?: boolean;
  error?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="bg-card rounded-xl border shadow-lg p-6 w-full max-w-2xl mx-4 max-h-[85vh] overflow-y-auto">
        <div className="flex items-center gap-2 mb-1">
          <Play className="w-5 h-5 text-primary" />
          <h3 className="text-lg font-semibold">{title}</h3>
        </div>
        <p className="text-sm text-muted-foreground mb-4">{description}</p>

        {/* Source info */}
        <div className="rounded-lg border bg-muted/30 p-3 mb-4 text-sm flex items-center gap-2">
          <Settings className="w-4 h-4 text-muted-foreground" />
          <span className="text-muted-foreground">Source:</span>
          <span className="font-medium">{sourceInfo}</span>
        </div>

        {/* Target config (children slot) */}
        {children}

        {/* Execution plan */}
        <div className="mb-4">
          <h4 className="text-sm font-medium mb-3 flex items-center gap-2">
            <Play className="w-4 h-4 text-primary" />
            Execution Plan
          </h4>
          <div className="space-y-2">
            {steps.map((step, i) => (
              <div key={step.agent} className="flex items-start gap-3 rounded-lg border p-3">
                <div className="flex items-center justify-center w-8 h-8 rounded-full bg-primary/10 text-sm flex-shrink-0">
                  {step.icon}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground">Step {i + 1}</span>
                    <span className="text-sm font-semibold">{step.agent} Agent</span>
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5">{step.desc}</p>
                </div>
              </div>
            ))}
            {/* Human review step for conversion plans */}
            {steps.length > 1 && (
              <div className="flex items-start gap-3 rounded-lg border border-orange-200 dark:border-orange-800 bg-orange-50 dark:bg-orange-950/30 p-3">
                <div className="flex items-center justify-center w-8 h-8 rounded-full bg-orange-100 dark:bg-orange-900/30 text-sm flex-shrink-0">
                  🛡️
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-orange-600">Review Gate</span>
                    <span className="text-sm font-semibold">Human-in-the-Loop</span>
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    After compatibility analysis, you&apos;ll review findings, add comments, and approve/reject before transformation proceeds.
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>

        {error && (
          <p className="text-sm text-destructive mb-3">Error: {error}</p>
        )}

        <div className="flex gap-3">
          <button
            onClick={onCancel}
            className="flex-1 border py-2 rounded-md text-sm font-medium"
          >
            Cancel
          </button>
          <button
            onClick={onConfirm}
            disabled={confirmDisabled}
            className="flex-1 bg-primary text-primary-foreground py-2 rounded-md text-sm font-medium disabled:opacity-50"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

// ══════════════════ Sub-components ══════════════════

function TabButton({ active, onClick, icon, label, count, alert }: {
  active: boolean; onClick: () => void; icon: React.ReactNode; label: string; count?: number; alert?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex items-center gap-1.5 px-4 py-3 text-sm font-medium border-b-2 transition-colors ${
        active ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"
      }`}
    >
      {icon}
      {label}
      {typeof count === "number" && count > 0 && (
        <span className={`ml-1 text-xs px-1.5 py-0.5 rounded-full ${alert ? "bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-300" : "bg-muted text-muted-foreground"}`}>
          {count}
        </span>
      )}
    </button>
  );
}

function buildActivityLog(
  project: any,
  files?: any[],
  agentRuns?: any[]
): Array<{ title: string; detail?: string; color: string; time: string; expandable?: boolean; output?: any; agentType?: string; tokens?: number; model?: string; duration?: string }> {
  const log: Array<{ title: string; detail?: string; color: string; time: string; ts: number; expandable?: boolean; output?: any; agentType?: string; tokens?: number; model?: string; duration?: string }> = [];

  const fmt = (d: string) => {
    const dt = new Date(d);
    return dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  };

  log.push({
    title: "Project created",
    detail: project.name,
    color: "bg-green-500",
    time: fmt(project.createdAt),
    ts: new Date(project.createdAt).getTime(),
  });

  if (project.sourceStoragePath) {
    log.push({
      title: "Source archive uploaded",
      detail: "to MinIO storage",
      color: "bg-green-500",
      time: fmt(project.updatedAt),
      ts: new Date(project.updatedAt).getTime() - 1000,
    });
  }

  if (project.totalFiles > 0) {
    log.push({
      title: `${project.totalFiles} files extracted`,
      detail: `${project.totalLoc.toLocaleString()} lines of code detected`,
      color: "bg-green-500",
      time: fmt(project.updatedAt),
      ts: new Date(project.updatedAt).getTime() - 500,
    });
  }

  if (project.sourceLanguage) {
    const langs = project.detectedLanguages || {};
    const langList = Object.entries(langs)
      .sort((a: any, b: any) => b[1] - a[1])
      .slice(0, 5)
      .map(([k, v]) => `${k}(${v})`)
      .join(", ");
    log.push({
      title: `Primary language: ${project.sourceLanguage}`,
      detail: langList ? `Languages: ${langList}` : undefined,
      color: "bg-purple-500",
      time: fmt(project.updatedAt),
      ts: new Date(project.updatedAt).getTime(),
    });
  }

  if (agentRuns) {
    for (const run of agentRuns) {
      const durationStr = run.durationMs ? `${(run.durationMs / 1000).toFixed(1)}s` : undefined;
      log.push({
        title: `Agent: ${run.agentType}`,
        detail: `${run.status}${durationStr ? ` (${durationStr})` : ""}${run.tokensUsed ? ` • ${run.tokensUsed.toLocaleString()} tokens` : ""}`,
        color: run.status === "COMPLETED" ? "bg-green-500" : run.status === "FAILED" ? "bg-red-500" : "bg-purple-500 animate-pulse",
        time: run.startedAt ? fmt(run.startedAt) : "...",
        ts: run.startedAt ? new Date(run.startedAt).getTime() : 0,
        expandable: true,
        output: run.output || run.errorMessage || null,
        agentType: run.agentType,
        tokens: run.tokensUsed,
        model: run.modelUsed,
        duration: durationStr,
      });
    }
  }

  const statusMap: Record<string, { title: string; color: string }> = {
    PARSING: { title: "Parsing code structure & building knowledge graph...", color: "bg-purple-500 animate-pulse" },
    ANALYZING: { title: "AI analysis in progress...", color: "bg-yellow-500 animate-pulse" },
    ANALYZED: { title: "Analysis complete — choose your action", color: "bg-emerald-500" },
    AWAITING_REVIEW: { title: "Awaiting your review approval", color: "bg-orange-500" },
    TRANSFORMING: { title: "Code transformation in progress...", color: "bg-purple-500 animate-pulse" },
    DOCUMENTING: { title: "Generating documentation...", color: "bg-purple-500 animate-pulse" },
    COMPLETED: { title: "Transformation complete!", color: "bg-green-500" },
    DOCUMENTED: { title: "Documentation complete!", color: "bg-green-500" },
    FAILED: { title: "Pipeline failed — see Errors tab", color: "bg-red-500" },
  };

  if (statusMap[project.status]) {
    log.push({
      title: statusMap[project.status].title,
      color: statusMap[project.status].color,
      time: "now",
      ts: Date.now(),
    });
  }

  return log.sort((a, b) => a.ts - b.ts);
}

function StatusBadge({ status }: { status: string }) {
  const config: Record<string, { color: string; bg: string }> = {
    CREATED: { color: "text-muted-foreground", bg: "bg-muted" },
    PARSING: { color: "text-purple-700", bg: "bg-purple-100" },
    ANALYZING: { color: "text-yellow-700", bg: "bg-yellow-100" },
    ANALYZED: { color: "text-emerald-700", bg: "bg-emerald-100" },
    AWAITING_REVIEW: { color: "text-orange-700", bg: "bg-orange-100" },
    TRANSFORMING: { color: "text-purple-700", bg: "bg-purple-100" },
    DOCUMENTING: { color: "text-purple-700", bg: "bg-purple-100" },
    COMPLETED: { color: "text-green-700", bg: "bg-green-100" },
    DOCUMENTED: { color: "text-green-700", bg: "bg-green-100" },
    FAILED: { color: "text-red-700", bg: "bg-red-100" },
  };

  const c = config[status] || config.CREATED;

  return (
    <span className={`px-3 py-1 rounded-full text-xs font-medium ${c.color} ${c.bg}`}>{status}</span>
  );
}

function StatCard({ icon, label, value }: { icon: React.ReactNode; label: string; value: any }) {
  return (
    <div className="rounded-lg border bg-card p-4">
      <div className="flex items-center gap-2 text-muted-foreground mb-2">{icon}<span className="text-xs">{label}</span></div>
      <div className="text-2xl font-bold">{value}</div>
    </div>
  );
}

function StatusDot({ status }: { status: string }) {
  const colorMap: Record<string, string> = {
    PENDING: "bg-gray-400",
    QUEUED: "bg-gray-400",
    PARSING: "bg-purple-500 animate-pulse",
    RUNNING: "bg-purple-500 animate-pulse",
    PARSED: "bg-green-500",
    ANALYZED: "bg-green-500",
    COMPLETED: "bg-green-500",
    TRANSFORMED: "bg-green-500",
    FAILED: "bg-red-500",
  };

  return <div className={`w-2 h-2 rounded-full ${colorMap[status] || "bg-gray-400"}`} />;
}

function DocFileItem({ doc }: { doc: any }) {
  const [expanded, setExpanded] = useState(false);
  const [content, setContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const loadContent = async () => {
    if (content !== null) {
      setExpanded(!expanded);
      return;
    }
    setLoading(true);
    try {
      const data = await api.getDocContent(doc.id);
      setContent(data.content);
      setExpanded(true);
    } catch {
      setContent("Failed to load documentation content.");
      setExpanded(true);
    }
    setLoading(false);
  };

  return (
    <div className="text-sm">
      <button
        onClick={loadContent}
        className="flex items-center gap-2 w-full text-left px-4 py-3 hover:bg-muted/50"
      >
        {loading ? (
          <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
        ) : expanded ? (
          <ChevronDown className="w-4 h-4 text-muted-foreground" />
        ) : (
          <ChevronRight className="w-4 h-4 text-muted-foreground" />
        )}
        {doc.isExecutiveSummary ? (
          <BarChart3 className="w-4 h-4 text-purple-500" />
        ) : (
          <FileText className="w-4 h-4 text-purple-500" />
        )}
        <span className="font-medium flex-1">{doc.isExecutiveSummary ? "Executive Summary" : doc.path}</span>
        {doc.isExecutiveSummary && (
          <span className="text-xs bg-purple-100 dark:bg-purple-900/30 text-purple-700 dark:text-purple-300 px-2 py-0.5 rounded-full">Summary</span>
        )}
      </button>
      {expanded && content && (
        <div className="px-4 pb-4 ml-6">
          <MermaidMarkdownRenderer content={content} />
        </div>
      )}
    </div>
  );
}

function MermaidMarkdownRenderer({ content }: { content: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [ReactMarkdown, setReactMarkdown] = useState<any>(null);
  const [remarkGfm, setRemarkGfm] = useState<any>(null);
  const [rehypeRaw, setRehypeRaw] = useState<any>(null);

  useEffect(() => {
    Promise.all([
      import("react-markdown"),
      import("remark-gfm"),
      import("rehype-raw"),
    ]).then(([rm, gfm, raw]) => {
      setReactMarkdown(() => rm.default);
      setRemarkGfm(() => gfm.default);
      setRehypeRaw(() => raw.default);
    });
  }, []);

  useEffect(() => {
    if (!containerRef.current) return;

    const renderMermaid = async () => {
      try {
        const mermaid = (await import("mermaid")).default;
        mermaid.initialize({ startOnLoad: false, theme: "default", securityLevel: "loose" });

        const blocks = containerRef.current?.querySelectorAll("code.language-mermaid");
        if (!blocks || blocks.length === 0) return;

        for (let i = 0; i < blocks.length; i++) {
          const codeEl = blocks[i] as HTMLElement;
          const preEl = codeEl.parentElement;
          if (!preEl || preEl.tagName !== "PRE") continue;

          const code = codeEl.textContent || "";
          if (!code.trim()) continue;

          try {
            const id = `mermaid-${Date.now()}-${i}`;
            const { svg } = await mermaid.render(id, code.trim());
            preEl.outerHTML = `<div class="my-4 overflow-x-auto bg-white dark:bg-gray-900 rounded-lg p-4 border">${svg}</div>`;
          } catch {
            // Keep the code block as fallback
          }
        }
      } catch {
        // Mermaid not available
      }
    };

    const timer = setTimeout(renderMermaid, 100);
    return () => clearTimeout(timer);
  }, [ReactMarkdown, content]);

  if (!ReactMarkdown) {
    return <div className="animate-pulse text-muted-foreground text-sm">Loading documentation...</div>;
  }

  return (
    <div ref={containerRef} className="prose dark:prose-invert max-w-none">
      <ReactMarkdown
        remarkPlugins={remarkGfm ? [remarkGfm] : []}
        rehypePlugins={rehypeRaw ? [rehypeRaw] : []}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
