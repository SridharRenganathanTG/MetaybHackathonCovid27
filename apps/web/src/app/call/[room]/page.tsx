import { Suspense } from "react";
import { Call } from "./call";

export default function CallPage() {
  return (
    <Suspense fallback={<p className="p-8">Loading call…</p>}>
      <Call />
    </Suspense>
  );
}
