// Step 0: list the provider's models, then probe tool calling on candidates (smallest first).
// Usage: npm run check -- [model ids...]    (no ids = just list models)
import OpenAI from 'openai';

const client = new OpenAI({ baseURL: process.env.LLM_BASE_URL, apiKey: process.env.LLM_API_KEY });
const candidates = process.argv.slice(2);

if (!candidates.length) {
	const ids: string[] = [];
	for await (const m of client.models.list()) ids.push(m.id);
	console.log(ids.sort().join('\n'));
	process.exit(0);
}

for (const model of candidates) {
	const t = Date.now();
	try {
		const res = await client.chat.completions.create({
			model,
			messages: [{ role: 'user', content: 'What is the weather in Paris? Use the tool.' }],
			tools: [{
				type: 'function',
				function: {
					name: 'get_weather',
					description: 'Get current weather for a city',
					parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
				},
			}],
		});
		const call = res.choices[0]?.message.tool_calls?.[0];
		const args = call?.type === 'function' ? JSON.parse(call.function.arguments) : null;
		const pass = call?.type === 'function' && call.function.name === 'get_weather' && /paris/i.test(args?.city ?? '');
		console.log(`${pass ? 'PASS' : 'FAIL'}  ${Date.now() - t}ms  ${model}${pass ? '' : `  -> ${JSON.stringify(res.choices[0]?.message).slice(0, 200)}`}`);
	} catch (e: any) {
		console.log(`ERR   ${Date.now() - t}ms  ${model}  -> ${e.status ?? ''} ${String(e.message).slice(0, 150)}`);
	}
}
