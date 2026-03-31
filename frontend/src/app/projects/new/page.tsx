"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { Upload, Github, ArrowRight } from "lucide-react";

export default function NewProjectPage() {
  const router = useRouter();
  const [step, setStep] = useState(1);
  const [form, setForm] = useState({
    name: "",
    description: "",
    sourceType: "upload",
    sourceUrl: "",
    sourceBranch: "main",
  });
  const [file, setFile] = useState<File | null>(null);

  const createMutation = useMutation({
    mutationFn: async () => {
      const { project } = await api.createProject(form);
      if (form.sourceType === "upload" && file) {
        await api.uploadSource(project.id, file);
      }
      return project;
    },
    onSuccess: (project) => {
      router.push(`/projects/${project.id}`);
    },
  });

  return (
    <div className="max-w-2xl mx-auto">
      <h1 className="text-2xl font-bold mb-8">Create New Project</h1>

      {/* Step indicator */}
      <div className="flex items-center gap-4 mb-8">
        {[1, 2].map((s) => (
          <div key={s} className="flex items-center gap-2">
            <div
              className={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-medium ${
                s <= step ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
              }`}
            >
              {s}
            </div>
            <span className="text-sm">{["Source", "Review"][s - 1]}</span>
            {s < 2 && <ArrowRight className="w-4 h-4 text-muted-foreground" />}
          </div>
        ))}
      </div>

      {/* Step 1: Source */}
      {step === 1 && (
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium mb-1">Project Name</label>
            <input
              type="text"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className="w-full rounded-md border bg-background px-3 py-2 text-sm"
              placeholder="My Legacy Migration"
            />
          </div>

          <div>
            <label className="block text-sm font-medium mb-1">Description</label>
            <textarea
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              className="w-full rounded-md border bg-background px-3 py-2 text-sm"
              rows={3}
              placeholder="Brief description of the project..."
            />
          </div>

          <div>
            <label className="block text-sm font-medium mb-3">Source</label>
            <div className="grid grid-cols-2 gap-3">
              <button
                onClick={() => setForm({ ...form, sourceType: "upload" })}
                className={`flex items-center gap-3 p-4 rounded-lg border ${
                  form.sourceType === "upload" ? "border-primary bg-primary/5" : ""
                }`}
              >
                <Upload className="w-5 h-5" />
                <div className="text-left">
                  <div className="text-sm font-medium">Upload ZIP</div>
                  <div className="text-xs text-muted-foreground">Up to 2GB</div>
                </div>
              </button>
              <button
                onClick={() => setForm({ ...form, sourceType: "github" })}
                className={`flex items-center gap-3 p-4 rounded-lg border ${
                  form.sourceType === "github" ? "border-primary bg-primary/5" : ""
                }`}
              >
                <Github className="w-5 h-5" />
                <div className="text-left">
                  <div className="text-sm font-medium">GitHub</div>
                  <div className="text-xs text-muted-foreground">Connect repo</div>
                </div>
              </button>
            </div>
          </div>

          {form.sourceType === "upload" && (
            <div>
              <label className="block text-sm font-medium mb-1">Upload Source Archive</label>
              <input
                type="file"
                accept=".zip,.tar.gz,.tgz"
                onChange={(e) => setFile(e.target.files?.[0] || null)}
                className="w-full text-sm"
              />
            </div>
          )}

          {form.sourceType === "github" && (
            <div>
              <label className="block text-sm font-medium mb-1">Repository URL</label>
              <input
                type="url"
                value={form.sourceUrl}
                onChange={(e) => setForm({ ...form, sourceUrl: e.target.value })}
                className="w-full rounded-md border bg-background px-3 py-2 text-sm"
                placeholder="https://github.com/org/repo"
              />
            </div>
          )}

          <button
            onClick={() => setStep(2)}
            disabled={!form.name || (form.sourceType === "upload" && !file)}
            className="w-full bg-primary text-primary-foreground py-2 rounded-md text-sm font-medium disabled:opacity-50"
          >
            Continue
          </button>
        </div>
      )}

      {/* Step 2: Review & Create */}
      {step === 2 && (
        <div className="space-y-4">
          <div className="rounded-lg border p-4 space-y-2">
            <h3 className="font-semibold">Project Summary</h3>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <div className="text-muted-foreground">Name:</div>
              <div>{form.name}</div>
              <div className="text-muted-foreground">Source:</div>
              <div>{form.sourceType === "upload" ? file?.name || "ZIP upload" : form.sourceUrl}</div>
            </div>
          </div>

          <div className="rounded-lg border bg-purple-50 dark:bg-purple-950/30 p-4 text-sm">
            <p className="font-medium text-purple-800 dark:text-purple-300 mb-1">What happens next?</p>
            <p className="text-muted-foreground">
              After creating the project, the system will automatically analyze your source code and provide
              recommended actions — such as upgrading to a newer version, converting to another language, or
              generating documentation with UML diagrams.
            </p>
          </div>

          <div className="flex gap-2">
            <button onClick={() => setStep(1)} className="flex-1 border py-2 rounded-md text-sm font-medium">
              Back
            </button>
            <button
              onClick={() => createMutation.mutate()}
              disabled={createMutation.isPending}
              className="flex-1 bg-primary text-primary-foreground py-2 rounded-md text-sm font-medium disabled:opacity-50"
            >
              {createMutation.isPending ? "Uploading & Indexing..." : "Create & Analyze"}
            </button>
          </div>

          {createMutation.isError && (
            <p className="text-sm text-destructive">Error: {(createMutation.error as Error).message}</p>
          )}
        </div>
      )}
    </div>
  );
}
