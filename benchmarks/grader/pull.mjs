const model = process.argv[2];
if (!model) throw new Error('Usage: node benchmarks/grader/pull.mjs <ollama-model>');
const response = await fetch('http://127.0.0.1:11434/api/pull', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, stream: true }),
});
if (!response.ok || !response.body) throw new Error(await response.text());
let pending = '', last = '';
const decoder = new TextDecoder();
for await (const bytes of response.body) {
  pending += decoder.decode(bytes, { stream: true });
  const lines = pending.split('\n'); pending = lines.pop();
  for (const line of lines.filter(Boolean)) {
    const progress = JSON.parse(line);
    if (progress.error) throw new Error(progress.error);
    const message = progress.total ? `${progress.digest} ${Math.floor(10 * (progress.completed ?? 0) / progress.total) * 10}%` : progress.status;
    if (message !== last) { console.log(message); last = message; }
  }
}
