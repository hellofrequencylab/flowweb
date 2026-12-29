#!/usr/bin/env node
// One question to a model server that speaks Ollama's chat API, as a child process of the local adapter
// so the SDK's wall clock and kill reach it (closing the connection makes the server stop generating).
// stdin: {"url","model","prompt","format","num_ctx","num_predict","out"}. The answer must be a JSON
// object; it is written to `out` in the current folder. The model gets no tools, files or network.
// stdout is one JSON object per line: turn, then result (or error).
import { readFileSync, writeFileSync } from 'node:fs';

const say = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const fail = (message) => {
  say({ t: 'error', message });
  process.exit(1);
};

const req = JSON.parse(readFileSync(0, 'utf8'));
let text = '';
let last = {};
try {
  const res = await fetch(new URL('/api/chat', req.url), {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: req.model,
      messages: [{ role: 'user', content: req.prompt }],
      stream: true,
      think: false,
      format: req.format,
      options: { temperature: 0, num_ctx: req.num_ctx, num_predict: req.num_predict },
    }),
  });
  if (!res.ok) fail(`the model server answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
  let buf = '';
  const decoder = new TextDecoder();
  const take = (line) => {
    if (!line.trim()) return;
    const o = JSON.parse(line);
    if (o.error) fail(`the model server stopped: ${String(o.error).slice(0, 200)}`);
    text += o.message?.content ?? '';
    if (o.done) last = o;
  };
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const line of lines) take(line);
  }
  take(buf);
} catch (e) {
  fail(`the model server could not be used: ${e.cause?.code ?? e.message}`);
}
say({
  t: 'turn',
  text,
  usage: { input_tokens: last.prompt_eval_count ?? 0, output_tokens: last.eval_count ?? 0 },
});
if (!last.done) fail('the answer ended early');
if (last.done_reason === 'length') fail('the answer was cut off at the length limit');
let answer;
try {
  answer = JSON.parse(text);
} catch {
  fail('the answer is not JSON');
}
if (answer === null || typeof answer !== 'object' || Array.isArray(answer))
  fail('the answer is not an object');
writeFileSync(req.out, `${JSON.stringify(answer, null, 2)}\n`, { mode: 0o600 });
say({ t: 'result', out: req.out });
