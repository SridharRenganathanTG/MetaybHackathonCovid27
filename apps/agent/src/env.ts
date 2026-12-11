// Dev preload (node --import): loads the env files in code, because passing ../.env as --env-file makes the
// watcher watch all of apps/ (web/.next included) and restart the agent mid-call on every web rebuild.
for (const f of ['../.env', '.env']) {
	try {
		process.loadEnvFile(f);
	} catch { /* missing file: fine */ }
}
