import { Suspense } from "react";
import { CallReportView } from "@/components/report/call-report";

/** The call report: opened from "View report" when a demo ends. */
export default function AnalyticsPage({ params }: PageProps<"/analytics/[sessionId]">) {
  return (
    <div className="bg-aurora min-h-dvh">
      <Suspense fallback={<div className="p-10 text-center text-muted">Loading the report…</div>}>
        {params.then(({ sessionId }) => (
          <CallReportView sessionId={sessionId} />
        ))}
      </Suspense>
    </div>
  );
}
