import { Suspense } from "react";
import { JoinScreen } from "@/components/join/join-screen";

/** The page a teammate opens from the Slack alert, usually on their phone. */
export default function JoinPage({ params }: PageProps<"/join/[sessionId]">) {
  return (
    <div className="bg-aurora flex min-h-dvh flex-col">
    <Suspense
      fallback={
        <div className="flex h-dvh items-center justify-center gap-3 text-muted">
          <span className="size-5 animate-spin rounded-full border-2 border-human/30 border-t-human" />
          Loading the brief…
        </div>
      }
    >
      {params.then(({ sessionId }) => (
        <JoinScreen sessionId={sessionId} />
      ))}
    </Suspense>
    </div>
  );
}
