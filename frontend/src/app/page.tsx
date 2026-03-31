import Link from "next/link";
import { ArrowRight, Code2, FileSearch, GitBranch, Layers, Shield } from "lucide-react";

export default function HomePage() {
  return (
    <div className="max-w-6xl mx-auto">
      <div className="text-center py-16">
        <h1 className="text-4xl font-bold tracking-tight mb-4">
          Universal Code Transformation Platform
        </h1>
        <p className="text-xl text-muted-foreground max-w-2xl mx-auto mb-8">
          AI-powered legacy code modernization. Convert any codebase to any target
          stack with semantic preservation.
        </p>
        <Link
          href="/projects/new"
          className="inline-flex items-center gap-2 bg-primary text-primary-foreground px-6 py-3 rounded-lg font-medium hover:bg-primary/90 transition-colors"
        >
          Start New Project <ArrowRight className="w-4 h-4" />
        </Link>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mt-8">
        <FeatureCard
          icon={<FileSearch className="w-8 h-8" />}
          title="Smart Detection"
          description="Automatic language detection across 30+ source languages including COBOL, PL/SQL, VB6, and mainframe assembly."
        />
        <FeatureCard
          icon={<Layers className="w-8 h-8" />}
          title="Semantic IR"
          description="Language-agnostic intermediate representation preserves business logic, data flow, and domain rules."
        />
        <FeatureCard
          icon={<Code2 className="w-8 h-8" />}
          title="Production Code"
          description="Generate idiomatic, compilable code with tests, documentation, and DevOps scaffolding."
        />
        <FeatureCard
          icon={<GitBranch className="w-8 h-8" />}
          title="Architecture Transform"
          description="Monolith to microservices decomposition with service boundary detection."
        />
        <FeatureCard
          icon={<Shield className="w-8 h-8" />}
          title="Human Review Gate"
          description="Every transformation decision is auditable. Review and approve before code is emitted."
        />
        <FeatureCard
          icon={<ArrowRight className="w-8 h-8" />}
          title="One-Click DevOps"
          description="Dockerfiles, K8s manifests, and CI/CD pipelines generated alongside your code."
        />
      </div>
    </div>
  );
}

function FeatureCard({
  icon,
  title,
  description,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
}) {
  return (
    <div className="rounded-lg border bg-card p-6">
      <div className="text-primary mb-3">{icon}</div>
      <h3 className="font-semibold text-lg mb-2">{title}</h3>
      <p className="text-sm text-muted-foreground">{description}</p>
    </div>
  );
}
