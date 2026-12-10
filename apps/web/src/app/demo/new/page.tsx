"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * Temporary: starts a new mock session straight away.
 * Step 3 turns this into the "Start a demo" form (name, company, what they want to see) that calls POST /api/demos.
 */
export default function NewDemoPage() {
  const router = useRouter();

  useEffect(() => {
    router.replace(`/demo/${Date.now().toString(36)}`);
  }, [router]);

  return (
    <div className="flex flex-1 items-center justify-center gap-3 text-muted">
      <span className="size-5 animate-spin rounded-full border-2 border-brand/30 border-t-brand" />
      Starting your demo…
    </div>
  );
}
