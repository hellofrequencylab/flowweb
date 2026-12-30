#!/usr/bin/env node
// One question to a model server that speaks the OpenAI chat API (Ollama, llama.cpp, vLLM and others), as a
// child process of the local adapter so the SDK's wall clock and kill reach it (closing the connection
// makes the server stop generating).
// stdin: {"url","model","prompt","schema","max_tokens","extra","out"}; url is the base address ending /v1.
// The answer must be a JSON object; it is written to `out` in the current folder. The model gets no
// tools, files or network. stdout is one JSON object per line: turn, then result (or error).
import { readFileSync, writeFileSync } from 'node:fs';

const say = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const fail = (message) => {
  say({ t: 'error', message });
  process.exit(1);
};

const req = JSON.parse(readFileSync(0, 'utf8'));
let text = '';
let usage = {};
let finish = null;
try {
  const res = await fetch(`${req.url.replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      ...req.extra,
      model: req.model,
      messages: [{ role: 'user', content: req.prompt }],
      stream: true,
      stream_options: { include_usage: true },
      temperature: 0,
      max_tokens: req.max_tokens,
      response_format: req.schema
        ? { type: 'json_schema', json_schema: { name: 'answer', schema: req.schema } }
        : { type: 'json_object' },
    }),
  });
  if (!res.ok) fail(`the model server answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
  let buf = '';
  const decoder = new TextDecoder();
  const take = (line) => {
    const data = line.startsWith('data:') ? line.slice(5).trim() : '';
    if (!data || data === '[DONE]') return;
    const o = JSON.parse(data);
    if (o.error) fail(`the model server stopped: ${String(o.error.message ?? o.error).slice(0, 200)}`);
    const choice = o.choices?.[0];
    text += choice?.delta?.content ?? '';
    if (choice?.finish_reason) finish = choice.finish_reason;
    if (o.usage) usage = o.usage;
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
  usage: { input_tokens: usage.prompt_tokens ?? 0, output_tokens: usage.completion_tokens ?? 0 },
});
if (!finish) fail('the answer ended early');
if (finish !== 'stop') fail(`the answer was cut off (${finish})`);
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
