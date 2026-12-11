import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The log directory is read when the modules load: point it at a temporary folder first.
const dir = mkdtempSync(join(tmpdir(), 'mm-invites-'));
process.env.LOG_DIR = dir;
const { logInvite, maskLink, INVITE_LOG } = await import('./invites.ts');

test('maskLink keeps only the first 4 characters of an escalation key', () => {
	assert.equal(maskLink('https://app.test/join/abc#expert=e1&key=AbCdEfGhIjKl'), 'https://app.test/join/abc#expert=e1&key=AbCd…');
	assert.equal(maskLink('https://app.test/expert/e1#key=ZZZZ1234'), 'https://app.test/expert/e1#key=ZZZZ…');
	assert.equal(maskLink('https://app.test/join/abc'), 'https://app.test/join/abc');
});

test('logInvite writes one line per step to invites.jsonl, never the full key', () => {
	logInvite({ session: 's1', escalationId: 'e1', department: 'sales', status: 'sending', link: 'https://app.test/join/abc#expert=e1&key=SECRETKEY123' });
	logInvite({ session: 's1', escalationId: 'e1', department: 'sales', status: 'sent', via: 'email', to: ['team@example.test'], ms: 420 });
	logInvite({ session: 's1', escalationId: 'e1', department: 'sales', status: 'joined', expert: 'Priya', waitedMs: 61_000 });
	const lines = readFileSync(INVITE_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
	assert.deepEqual(lines.map((l) => l.status), ['sending', 'sent', 'joined']);
	assert.equal(lines[0].link, 'https://app.test/join/abc#expert=e1&key=SECR…');
	assert.ok(!readFileSync(INVITE_LOG, 'utf8').includes('SECRETKEY123'));
	assert.equal(lines[1].via, 'email');
	assert.equal(lines[2].waitedMs, 61_000);
	// The session log gets the same step.
	assert.match(readFileSync(join(dir, 's1.jsonl'), 'utf8'), /"event":"invite.joined"/);
});
