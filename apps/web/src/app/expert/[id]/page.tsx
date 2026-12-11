import { Suspense } from "react";
import { ExpertJoin } from "./expert-join";

/**
 * Phase 7 (expert handoff): where a colleague joins a live MetaMate demo after an escalation.
 * The link, /expert/<escalationId>#key=<key>, comes from an operator (`npm run escalations` in apps/agent).
 */
export default function ExpertPage({ params }: PageProps<"/expert/[id]">) {
  return (
    <Suspense fallback={<p className="p-8">Loading briefing…</p>}>
      <Expert params={params} />
    </Suspense>
  );
}

async function Expert({ params }: { params: PageProps<"/expert/[id]">["params"] }) {
  const { id } = await params;
  return <ExpertJoin escalationId={id} />;
}
