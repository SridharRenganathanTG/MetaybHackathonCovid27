// Lists open expert escalations with their join links, for an operator to pass on to the right colleague.
// Needs AGENT_SERVICE_SECRET (from apps/.env), like any server-to-server caller. A join link is a credential:
// send it only to the person who should join the call.
// Usage: npm run escalations (with the agent running)
const BASE = `http://localhost:${process.env.AGENT_PORT ?? process.env.PORT ?? 4100}`;
const secret = process.env.AGENT_SERVICE_SECRET;

const res = await fetch(`${BASE}/escalations`, { headers: secret ? { 'x-agent-secret': secret } : {} });
if (!res.ok) {
	console.error(`The agent answered HTTP ${res.status}. Is it running, and is AGENT_SERVICE_SECRET set?`);
	process.exit(1);
}
const { escalations } = (await res.json()) as {
	escalations: { escalationId: string; department: string; question: string; status: string; createdAt: number; joinUrl: string; expertName?: string; invite?: { status: string; via?: string; recipients?: number; reason?: string } }[];
};
if (!escalations.length) console.log('No open escalations.');
for (const e of escalations) {
	console.log(`${new Date(e.createdAt).toLocaleTimeString()}  ${e.department.padEnd(16)} ${e.status.padEnd(10)} "${e.question.slice(0, 80)}"${e.expertName ? `  (${e.expertName})` : ''}`);
	if (e.invite) console.log(`  invite: ${e.invite.status}${e.invite.via ? ` via ${e.invite.via}` : ''}${e.invite.recipients ? ` to ${e.invite.recipients}` : ''}${e.invite.reason ? ` (${e.invite.reason})` : ''}`);
	console.log(`  join: ${e.joinUrl}\n`);
}
