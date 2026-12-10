import { Suspense } from "react";
import { CallRoom } from "@/components/call/call-room";

export default function DemoPage({ params }: PageProps<"/demo/[sessionId]">) {
  return (
    <Suspense fallback={<Connecting />}>
      {params.then(({ sessionId }) => (
        <CallRoom sessionId={sessionId} />
      ))}
    </Suspense>
  );
}

function Connecting() {
  return (
    <div className="flex h-dvh items-center justify-center gap-3 text-muted">
      <span className="size-5 animate-spin rounded-full border-2 border-brand/30 border-t-brand" />
      Connecting to your demo…
    </div>
  );
}
