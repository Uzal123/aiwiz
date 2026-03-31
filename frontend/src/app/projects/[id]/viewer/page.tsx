"use client";

import { useParams, useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/lib/api";
import {
  ArrowLeft,
  FileCode,
  FolderOpen,
  Folder,
  ChevronRight,
  ChevronDown,
  Loader2,
  Copy,
  Check,
  Eye,
  GitCompare,
} from "lucide-react";

// Language to syntax class mapping
const LANG_MAP: Record<string, string> = {
  Java: "java", Python: "python", TypeScript: "typescript", JavaScript: "javascript",
  "C#": "csharp", Go: "go", Rust: "rust", Kotlin: "kotlin", COBOL: "cobol",
  SQL: "sql", "PL/SQL": "sql", XML: "xml", JSON: "json", YAML: "yaml",
  HTML: "html", CSS: "css", Shell: "bash", Markdown: "markdown",
};

function getLanguageFromPath(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() || "";
  const map: Record<string, string> = {
    java: "java", py: "python", ts: "typescript", js: "javascript",
    cs: "csharp", go: "go", rs: "rust", kt: "kotlin", cbl: "cobol",
    cob: "cobol", sql: "sql", xml: "xml", json: "json", yaml: "yaml",
    yml: "yaml", html: "html", css: "css", sh: "bash", md: "markdown",
    gradle: "groovy", toml: "toml", dockerfile: "dockerfile",
  };
  return map[ext] || "plaintext";
}

interface TreeNode {
  name: string;
  path: string;
  isDir: boolean;
  children: TreeNode[];
  fileId?: string;
  language?: string;
}

function buildFileTree(files: Array<{ id: string; outputPath: string; language: string | null }>): TreeNode[] {
  const root: TreeNode[] = [];

  for (const file of files) {
    const parts = file.outputPath.split("/");
    let current = root;

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const isLast = i === parts.length - 1;
      const existingNode = current.find((n) => n.name === part && n.isDir === !isLast);

      if (existingNode) {
        current = existingNode.children;
      } else {
        const node: TreeNode = {
          name: part,
          path: parts.slice(0, i + 1).join("/"),
          isDir: !isLast,
          children: [],
          fileId: isLast ? file.id : undefined,
          language: isLast ? (file.language || undefined) : undefined,
        };
        current.push(node);
        current = node.children;
      }
    }
  }

  // Sort: folders first, then files, alphabetical
  const sortTree = (nodes: TreeNode[]): TreeNode[] => {
    nodes.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const n of nodes) {
      if (n.children.length > 0) sortTree(n.children);
    }
    return nodes;
  };

  return sortTree(root);
}

export default function FileViewerPage() {
  const params = useParams();
  const router = useRouter();
  const projectId = params.id as string;
  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set());
  const [copied, setCopied] = useState(false);
  const [viewMode, setViewMode] = useState<"output" | "diff">("output");

  const { data: projectData } = useQuery({
    queryKey: ["project", projectId],
    queryFn: () => api.getProject(projectId),
  });

  const { data: outputData, isLoading: filesLoading } = useQuery({
    queryKey: ["output-files", projectId],
    queryFn: () => api.getOutputFiles(projectId),
  });

  const { data: fileContent, isLoading: contentLoading } = useQuery({
    queryKey: ["file-content", selectedFileId, viewMode],
    queryFn: () => {
      if (!selectedFileId) return null;
      return viewMode === "output"
        ? api.getFileOutputContent(selectedFileId)
        : api.getFileSourceContent(selectedFileId);
    },
    enabled: !!selectedFileId,
  });

  const tree = outputData?.files ? buildFileTree(outputData.files) : [];

  const toggleDir = (path: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const handleCopy = async () => {
    if (fileContent?.content) {
      await navigator.clipboard.writeText(fileContent.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const renderTreeNode = (node: TreeNode, depth: number = 0) => {
    if (node.isDir) {
      const isExpanded = expandedDirs.has(node.path);
      return (
        <div key={node.path}>
          <button
            onClick={() => toggleDir(node.path)}
            className="flex items-center gap-1.5 w-full text-left px-2 py-1 hover:bg-muted/50 text-sm"
            style={{ paddingLeft: `${depth * 16 + 8}px` }}
          >
            {isExpanded ? (
              <ChevronDown className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
            )}
            {isExpanded ? (
              <FolderOpen className="w-4 h-4 text-yellow-500 flex-shrink-0" />
            ) : (
              <Folder className="w-4 h-4 text-yellow-500 flex-shrink-0" />
            )}
            <span className="truncate">{node.name}</span>
          </button>
          {isExpanded && node.children.map((child) => renderTreeNode(child, depth + 1))}
        </div>
      );
    }

    const isSelected = node.fileId === selectedFileId;
    return (
      <button
        key={node.path}
        onClick={() => node.fileId && setSelectedFileId(node.fileId)}
        className={`flex items-center gap-1.5 w-full text-left px-2 py-1 text-sm ${
          isSelected ? "bg-primary/10 text-primary font-medium" : "hover:bg-muted/50"
        }`}
        style={{ paddingLeft: `${depth * 16 + 8}px` }}
      >
        <FileCode className="w-4 h-4 text-purple-400 flex-shrink-0" />
        <span className="truncate">{node.name}</span>
      </button>
    );
  };

  const selectedFile = outputData?.files?.find((f: any) => f.id === selectedFileId);
  const langClass = fileContent?.path ? getLanguageFromPath(fileContent.path) : "plaintext";

  return (
    <div className="h-[calc(100vh-64px)] flex flex-col">
      {/* Top bar */}
      <div className="flex items-center justify-between border-b bg-card px-4 py-2">
        <div className="flex items-center gap-3">
          <button
            onClick={() => router.push(`/projects/${projectId}`)}
            className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="w-4 h-4" />
            Back
          </button>
          <span className="text-sm font-medium">{projectData?.project?.name || "Project"}</span>
          <span className="text-xs text-muted-foreground">
            {outputData?.total || 0} transformed files
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setViewMode("output")}
            className={`flex items-center gap-1 px-2 py-1 rounded text-xs font-medium ${
              viewMode === "output" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
            }`}
          >
            <Eye className="w-3.5 h-3.5" />
            Output
          </button>
          <button
            onClick={() => setViewMode("diff")}
            className={`flex items-center gap-1 px-2 py-1 rounded text-xs font-medium ${
              viewMode === "diff" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
            }`}
          >
            <GitCompare className="w-3.5 h-3.5" />
            Source
          </button>
        </div>
      </div>

      <div className="flex flex-1 overflow-hidden">
        {/* File tree - left panel */}
        <div className="w-[280px] border-r bg-card overflow-y-auto flex-shrink-0">
          <div className="px-3 py-2 border-b text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Explorer
          </div>
          {filesLoading ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
            </div>
          ) : tree.length === 0 ? (
            <div className="px-3 py-8 text-center text-sm text-muted-foreground">
              No output files yet
            </div>
          ) : (
            <div className="py-1">
              {tree.map((node) => renderTreeNode(node))}
            </div>
          )}
        </div>

        {/* Code panel - right */}
        <div className="flex-1 flex flex-col overflow-hidden bg-[#1e1e1e]">
          {!selectedFileId ? (
            <div className="flex-1 flex items-center justify-center text-muted-foreground">
              <div className="text-center">
                <FileCode className="w-12 h-12 mx-auto mb-3 opacity-50" />
                <p className="text-sm">Select a file to view its content</p>
              </div>
            </div>
          ) : contentLoading ? (
            <div className="flex-1 flex items-center justify-center">
              <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <>
              {/* File tab bar */}
              <div className="flex items-center justify-between border-b border-[#333] bg-[#252526] px-4 py-1.5">
                <div className="flex items-center gap-2 text-sm text-gray-300">
                  <FileCode className="w-4 h-4 text-purple-400" />
                  <span>{fileContent?.path || selectedFile?.outputPath}</span>
                  <span className="text-xs text-gray-500">
                    ({viewMode === "output" ? "transformed" : "original source"})
                  </span>
                </div>
                <button
                  onClick={handleCopy}
                  className="flex items-center gap-1 px-2 py-1 rounded text-xs text-gray-400 hover:text-gray-200 hover:bg-[#333]"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-green-400" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? "Copied" : "Copy"}
                </button>
              </div>

              {/* Code content */}
              <div className="flex-1 overflow-auto">
                <pre className="p-4 text-sm leading-relaxed">
                  <code className={`language-${langClass}`}>
                    {(fileContent?.content || "").split("\n").map((line, i) => (
                      <div key={i} className="flex">
                        <span className="inline-block w-12 text-right pr-4 text-gray-600 select-none text-xs leading-relaxed">
                          {i + 1}
                        </span>
                        <span className="text-gray-200 whitespace-pre">{line}</span>
                      </div>
                    ))}
                  </code>
                </pre>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
