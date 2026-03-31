"use client";

import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useState, useEffect, useRef } from "react";
import { api } from "@/lib/api";
import {
  ArrowLeft,
  FileText,
  FolderOpen,
  Folder,
  ChevronRight,
  ChevronDown,
  Loader2,
  BookOpen,
  BarChart3,
  Copy,
  Check,
} from "lucide-react";

// ========================== FILE TREE ==========================

interface DocTreeNode {
  name: string;
  path: string;
  isDir: boolean;
  children: DocTreeNode[];
  fileId?: string;
  isExecutiveSummary?: boolean;
}

function buildDocTree(
  files: Array<{ id: string; path: string; filename: string }>
): DocTreeNode[] {
  const root: DocTreeNode[] = [];

  for (const file of files) {
    const cleanPath = file.path.replace(/^docs\/(source|output)\//, "");
    const parts = cleanPath.split("/");
    let current = root;
    const isExecSummary = file.filename === "EXECUTIVE_SUMMARY.md";

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const isLast = i === parts.length - 1;
      const existingNode = current.find(
        (n) => n.name === part && n.isDir === !isLast
      );

      if (existingNode) {
        current = existingNode.children;
      } else {
        const node: DocTreeNode = {
          name: part,
          path: parts.slice(0, i + 1).join("/"),
          isDir: !isLast,
          children: [],
          fileId: isLast ? file.id : undefined,
          isExecutiveSummary: isLast ? isExecSummary : undefined,
        };
        current.push(node);
        current = node.children;
      }
    }
  }

  const sortTree = (nodes: DocTreeNode[]): DocTreeNode[] => {
    nodes.sort((a, b) => {
      if (a.isExecutiveSummary && !b.isExecutiveSummary) return -1;
      if (!a.isExecutiveSummary && b.isExecutiveSummary) return 1;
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

// ========================== MARKDOWN CLEANUP ==========================

/**
 * Cleans LLM-generated markdown output:
 * - Unwraps one or more ```markdown ... ``` fence wrappers (LLM artifacts)
 * - Preserves nested fences (```mermaid, ```java, etc.)
 * - Keeps inter-block content (e.g. `---` separators) intact
 * - Collapses excessive blank lines
 */
function cleanMarkdownContent(raw: string): string {
  if (!raw) return "";

  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const result: string[] = [];
  let inMarkdownFence = false;
  let fenceDepth = 0; // tracks nested code fences inside a ```markdown wrapper

  for (const line of lines) {
    const trimmed = line.trim();

    if (!inMarkdownFence) {
      // Detect a ```markdown opening (with optional trailing spaces)
      if (/^```markdown\s*$/.test(trimmed)) {
        inMarkdownFence = true;
        fenceDepth = 0;
        // Skip the wrapper opening line entirely
        continue;
      }
      // Outside any wrapper — keep as-is (separators, stray text, etc.)
      result.push(line);
    } else {
      // Inside a ```markdown wrapper
      if (/^```\S/.test(trimmed)) {
        // Opening a nested code fence (e.g. ```mermaid, ```java, ```cobol)
        fenceDepth++;
        result.push(line);
      } else if (trimmed === "```") {
        if (fenceDepth > 0) {
          // Closing a nested code fence — keep it
          fenceDepth--;
          result.push(line);
        } else {
          // Closing the ```markdown wrapper itself — skip it
          inMarkdownFence = false;
        }
      } else {
        result.push(line);
      }
    }
  }

  // Handle malformed LLM output that never closed the fence — content already collected
  let content = result.join("\n");

  // Collapse 3+ consecutive blank lines to 2
  content = content.replace(/\n{3,}/g, "\n\n");

  return content.trim();
}

// ========================== MERMAID DIAGRAM COMPONENT ==========================

function MermaidDiagram({ code }: { code: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [rendered, setRendered] = useState(false);

  useEffect(() => {
    let cancelled = false;

    const render = async () => {
      if (!ref.current || !code.trim()) return;

      try {
        const mermaid = (await import("mermaid")).default;
        mermaid.initialize({
          startOnLoad: false,
          theme: "default",
          securityLevel: "loose",
          fontFamily: "inherit",
        });

        const id = `mermaid-${Math.random().toString(36).slice(2)}`;
        const { svg } = await mermaid.render(id, code.trim());

        if (!cancelled && ref.current) {
          ref.current.innerHTML = svg;
          setRendered(true);
        }
      } catch (e: any) {
        if (!cancelled) {
          setError(e?.message || "Failed to render diagram");
        }
      }
    };

    render();
    return () => {
      cancelled = true;
    };
  }, [code]);

  if (error) {
    return (
      <div className="my-4 rounded-lg border border-red-200 bg-red-50 p-4">
        <p className="text-xs font-medium text-red-600 mb-2">
          Diagram render error
        </p>
        <pre className="text-xs text-red-500 overflow-x-auto whitespace-pre-wrap">
          {code}
        </pre>
      </div>
    );
  }

  return (
    <div className="my-6 overflow-x-auto rounded-lg border bg-white p-4 shadow-sm flex justify-center">
      {!rendered && (
        <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
          <Loader2 className="w-4 h-4 animate-spin" />
          Rendering diagram...
        </div>
      )}
      <div ref={ref} />
    </div>
  );
}

// ========================== MERMAID MARKDOWN RENDERER ==========================

function MermaidMarkdownRenderer({ content }: { content: string }) {
  const [modules, setModules] = useState<{
    ReactMarkdown: any;
    remarkGfm: any;
  } | null>(null);

  useEffect(() => {
    Promise.all([import("react-markdown"), import("remark-gfm")]).then(
      ([rm, gfm]) => {
        setModules({
          ReactMarkdown: rm.default,
          remarkGfm: gfm.default,
        });
      }
    );
  }, []);

  if (!modules) {
    return (
      <div className="flex items-center justify-center p-12 text-sm text-muted-foreground">
        <Loader2 className="w-4 h-4 animate-spin mr-2" />
        Loading documentation...
      </div>
    );
  }

  const cleaned = cleanMarkdownContent(content);
  const { ReactMarkdown, remarkGfm } = modules;

  return (
    <div className="w-full max-w-5xl mx-auto px-8 py-8">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          // ---- Mermaid / Code blocks ----
          code({ node, inline, className, children, ...props }: any) {
            const lang = (className || "").replace("language-", "");
            const codeStr = String(children).replace(/\n$/, "");

            // react-markdown v8+ dropped the `inline` prop.
            // Detect inline: no language class AND no newline in content.
            const isInline = inline === true || (!lang && !codeStr.includes("\n"));

            if (!isInline && lang === "mermaid") {
              return <MermaidDiagram code={codeStr} />;
            }

            if (!isInline) {
              return (
                <div className="my-4 rounded-lg overflow-hidden border">
                  <div className="flex items-center justify-between bg-zinc-800 px-4 py-1.5">
                    <span className="text-xs text-zinc-400 font-mono">
                      {lang || "code"}
                    </span>
                  </div>
                  <pre className="overflow-x-auto bg-zinc-900 px-4 py-4 text-sm text-zinc-100 font-mono leading-relaxed">
                    <code>{codeStr}</code>
                  </pre>
                </div>
              );
            }

            return (
              <code
                className="bg-muted text-foreground px-1.5 py-0.5 rounded text-[0.85em] font-mono"
                {...props}
              >
                {children}
              </code>
            );
          },

          // ---- Headings ----
          h1({ children }: any) {
            return (
              <h1 className="text-3xl font-bold text-foreground mt-2 mb-4 pb-3 border-b">
                {children}
              </h1>
            );
          },
          h2({ children }: any) {
            return (
              <h2 className="text-2xl font-semibold text-foreground mt-10 mb-3 pb-2 border-b">
                {children}
              </h2>
            );
          },
          h3({ children }: any) {
            return (
              <h3 className="text-lg font-semibold text-foreground mt-6 mb-2">
                {children}
              </h3>
            );
          },
          h4({ children }: any) {
            return (
              <h4 className="text-base font-semibold text-foreground mt-4 mb-1">
                {children}
              </h4>
            );
          },

          // ---- Paragraph ----
          p({ children }: any) {
            return (
              <p className="text-sm leading-7 text-foreground/90 my-3">
                {children}
              </p>
            );
          },

          // ---- Lists ----
          ul({ children }: any) {
            return (
              <ul className="my-3 ml-6 list-disc space-y-1 text-sm text-foreground/90">
                {children}
              </ul>
            );
          },
          ol({ children }: any) {
            return (
              <ol className="my-3 ml-6 list-decimal space-y-1 text-sm text-foreground/90">
                {children}
              </ol>
            );
          },
          li({ children }: any) {
            return <li className="leading-7">{children}</li>;
          },

          // ---- Blockquote ----
          blockquote({ children }: any) {
            return (
              <blockquote className="border-l-4 border-primary/40 pl-4 my-4 text-muted-foreground italic text-sm">
                {children}
              </blockquote>
            );
          },

          // ---- HR ----
          hr() {
            return <hr className="my-8 border-border" />;
          },

          // ---- Strong / Em ----
          strong({ children }: any) {
            return (
              <strong className="font-semibold text-foreground">
                {children}
              </strong>
            );
          },
          em({ children }: any) {
            return <em className="italic text-foreground/80">{children}</em>;
          },

          // ---- Table ----
          table({ children }: any) {
            return (
              <div className="my-6 overflow-x-auto rounded-lg border">
                <table className="w-full text-sm border-collapse">
                  {children}
                </table>
              </div>
            );
          },
          thead({ children }: any) {
            return <thead className="bg-muted/60">{children}</thead>;
          },
          th({ children }: any) {
            return (
              <th className="px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground border-b">
                {children}
              </th>
            );
          },
          td({ children }: any) {
            return (
              <td className="px-4 py-2.5 text-foreground/90 border-b border-border/50">
                {children}
              </td>
            );
          },
          tr({ children }: any) {
            return (
              <tr className="hover:bg-muted/30 transition-colors">{children}</tr>
            );
          },

          // ---- Link ----
          a({ href, children }: any) {
            return (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary underline underline-offset-2 hover:text-primary/80"
              >
                {children}
              </a>
            );
          },
        }}
      >
        {cleaned}
      </ReactMarkdown>
    </div>
  );
}

// ========================== BREADCRUMBS ==========================

function Breadcrumbs({
  path,
  projectName,
}: {
  path: string;
  projectName: string;
}) {
  const parts = path.split("/");
  return (
    <div className="flex items-center gap-1 text-xs text-muted-foreground overflow-x-auto">
      <span className="text-foreground font-medium truncate max-w-[120px]">
        {projectName}
      </span>
      {parts.map((part, i) => (
        <span key={i} className="flex items-center gap-1">
          <ChevronRight className="w-3 h-3 flex-shrink-0" />
          <span
            className={
              i === parts.length - 1
                ? "text-foreground font-medium"
                : "truncate max-w-[150px]"
            }
          >
            {part}
          </span>
        </span>
      ))}
    </div>
  );
}

// ========================== MAIN PAGE ==========================

export default function DocsViewerPage() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const projectId = params.id as string;
  const initialTarget =
    (searchParams.get("target") as "source" | "output") || "source";

  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set());
  const [docTarget, setDocTarget] = useState<"source" | "output">(
    initialTarget
  );
  const [copied, setCopied] = useState(false);

  const { data: projectData } = useQuery({
    queryKey: ["project", projectId],
    queryFn: () => api.getProject(projectId),
  });

  const { data: docFilesData, isLoading: filesLoading } = useQuery({
    queryKey: ["doc-files", projectId, docTarget],
    queryFn: () => api.getDocFiles(projectId, docTarget),
  });

  const { data: fileContent, isLoading: contentLoading } = useQuery({
    queryKey: ["doc-content", selectedFileId],
    queryFn: () => {
      if (!selectedFileId) return null;
      return api.getDocContent(selectedFileId);
    },
    enabled: !!selectedFileId,
  });

  // Auto-select executive summary on load
  useEffect(() => {
    if (docFilesData?.files?.length && !selectedFileId) {
      const exec = docFilesData.files.find(
        (f: any) => f.filename === "EXECUTIVE_SUMMARY.md"
      );
      setSelectedFileId(exec ? exec.id : docFilesData.files.id);
    }
  }, [docFilesData]);

  // Reset selection when target changes
  useEffect(() => {
    setSelectedFileId(null);
  }, [docTarget]);

  const tree = docFilesData?.files ? buildDocTree(docFilesData.files) : [];

  const toggleDir = (path: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  // Auto-expand all directories on load
  useEffect(() => {
    if (docFilesData?.files) {
      const allDirs = new Set<string>();
      for (const file of docFilesData.files) {
        const cleanPath = file.path.replace(/^docs\/(source|output)\//, "");
        const parts = cleanPath.split("/");
        for (let i = 1; i < parts.length; i++) {
          allDirs.add(parts.slice(0, i).join("/"));
        }
      }
      setExpandedDirs(allDirs);
    }
  }, [docFilesData]);

  const handleCopy = async () => {
    if (fileContent?.content) {
      await navigator.clipboard.writeText(fileContent.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const renderTreeNode = (node: DocTreeNode, depth: number = 0) => {
    if (node.isDir) {
      const isExpanded = expandedDirs.has(node.path);
      return (
        <div key={node.path}>
          <button
            onClick={() => toggleDir(node.path)}
            className="flex items-center gap-1.5 w-full text-left px-2 py-1.5 hover:bg-muted/50 text-sm"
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
          {isExpanded &&
            node.children.map((child) => renderTreeNode(child, depth + 1))}
        </div>
      );
    }

    const isSelected = node.fileId === selectedFileId;
    const Icon = node.isExecutiveSummary ? BarChart3 : FileText;
    const iconColor = node.isExecutiveSummary
      ? "text-purple-500"
      : "text-blue-400";

    return (
      <button
        key={node.path}
        onClick={() => node.fileId && setSelectedFileId(node.fileId)}
        className={`flex items-center gap-1.5 w-full text-left px-2 py-1.5 text-sm ${
          isSelected
            ? "bg-primary/10 text-primary font-medium"
            : "hover:bg-muted/50"
        }`}
        style={{ paddingLeft: `${depth * 16 + 8}px` }}
      >
        <Icon className={`w-4 h-4 ${iconColor} flex-shrink-0`} />
        <span className="truncate">
          {node.isExecutiveSummary ? "Executive Summary" : node.name}
        </span>
      </button>
    );
  };

  const selectedFile = docFilesData?.files?.find(
    (f: any) => f.id === selectedFileId
  );
  const selectedPath =
    selectedFile?.path?.replace(/^docs\/(source|output)\//, "") || "";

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
          <BookOpen className="w-4 h-4 text-blue-500" />
          <span className="text-sm font-medium">
            {projectData?.project?.name || "Project"}
          </span>
          <span className="text-xs text-muted-foreground">Documentation</span>
          <span className="text-xs bg-muted px-2 py-0.5 rounded-full">
            {docFilesData?.total || 0} files
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setDocTarget("source")}
            className={`flex items-center gap-1 px-3 py-1 rounded text-xs font-medium ${
              docTarget === "source"
                ? "bg-primary text-primary-foreground"
                : "bg-muted text-muted-foreground"
            }`}
          >
            Source
          </button>
          {projectData?.project?.status === "COMPLETED" && (
            <button
              onClick={() => setDocTarget("output")}
              className={`flex items-center gap-1 px-3 py-1 rounded text-xs font-medium ${
                docTarget === "output"
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-muted-foreground"
              }`}
            >
              Transformed
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-1 overflow-hidden">
        {/* File tree - left panel */}
        <div className="w-[280px] border-r bg-card overflow-y-auto flex-shrink-0">
          <div className="px-3 py-2 border-b text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Documentation Files
          </div>
          {filesLoading ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
            </div>
          ) : tree.length === 0 ? (
            <div className="px-3 py-8 text-center text-sm text-muted-foreground">
              <BookOpen className="w-8 h-8 mx-auto mb-2 opacity-40" />
              <p>No documentation files</p>
            </div>
          ) : (
            <div className="py-1">
              {tree.map((node) => renderTreeNode(node))}
            </div>
          )}
        </div>

        {/* Documentation panel - right */}
        <div className="flex-1 flex flex-col overflow-hidden">
          {!selectedFileId ? (
            <div className="flex-1 flex items-center justify-center text-muted-foreground bg-background">
              <div className="text-center">
                <BookOpen className="w-12 h-12 mx-auto mb-3 opacity-50" />
                <p className="text-sm">
                  Select a file to view its documentation
                </p>
              </div>
            </div>
          ) : contentLoading ? (
            <div className="flex-1 flex items-center justify-center bg-background">
              <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <>
              {/* Breadcrumb bar */}
              <div className="flex items-center justify-between border-b bg-card px-4 py-2 flex-shrink-0">
                <Breadcrumbs
                  path={selectedPath}
                  projectName={projectData?.project?.name || "Project"}
                />
                <button
                  onClick={handleCopy}
                  className="flex items-center gap-1 px-2 py-1 rounded text-xs text-muted-foreground hover:text-foreground hover:bg-muted"
                >
                  {copied ? (
                    <Check className="w-3.5 h-3.5 text-green-500" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copied ? "Copied" : "Copy Markdown"}
                </button>
              </div>

              {/* Rendered markdown content */}
              <div className="flex-1 overflow-auto bg-background">
                <MermaidMarkdownRenderer
                  content={fileContent?.content || ""}
                />
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}