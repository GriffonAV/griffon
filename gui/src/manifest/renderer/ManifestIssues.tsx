import { AlertTriangle } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { ManifestIssue } from "@/manifest/engine/griffonManifest";

type Props = {
  issues: ManifestIssue[];
};

export default function ManifestIssues({ issues }: Props) {
  if (issues.length === 0) return null;

  const errorCount = issues.filter((issue) => issue.severity === "error").length;
  const warningCount = issues.length - errorCount;
  const summary = [
    errorCount ? `${errorCount} error${errorCount > 1 ? "s" : ""}` : null,
    warningCount ? `${warningCount} warning${warningCount > 1 ? "s" : ""}` : null,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <Alert variant={errorCount ? "destructive" : "default"} className="w-full">
      <AlertTriangle />
      <AlertTitle>Plugin manifest problems ({summary})</AlertTitle>
      <AlertDescription>
        <details className="w-full">
          <summary className="cursor-pointer select-none">
            Parts of this extension may not appear or respond. Show details
          </summary>
          <ul className="mt-2 flex flex-col gap-2">
            {issues.map((issue, index) => (
              <li key={`${issue.location}-${index}`} className="text-xs">
                <span className="font-semibold uppercase">{issue.severity}</span>{" "}
                <span className="font-mono">{issue.location}</span>: {issue.message}
              </li>
            ))}
          </ul>
        </details>
      </AlertDescription>
    </Alert>
  );
}
