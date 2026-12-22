// Mock of the OpenAI Chat Completions streaming API for offline tests.
// Turn 1: two parallel tool calls (list_dir, write_file) with arguments split over chunks.
// Turn 2: plain text answer.
// Usage: node test/mock-openai.ts  (listens on :4012, logs requests to /tmp/kodo-mock-openai.json)
// MOCK_EFFORT=unknown        → reject any request that sends reasoning_effort (like an old server)
// MOCK_EFFORT=low,medium,high → accept only these reasoning_effort values
// MOCK_OVERFLOW=1             → answer the first long request with a "context length exceeded" error
// MOCK_STATUS=404           → answer every request with this HTTP status (e.g. model not found)
// Summary requests (kodo's /compact) get a fixed summary text.
import http from "node:http";
import fs from "node:fs";

const requests: unknown[] = [];
let turn = 0;
let overflowed = false;

const chunk = (delta: object, finish: string | null = null) => ({
  id: "chatcmpl-1",
  object: "chat.completion.chunk",
  created: 0,
  model: "gpt-mock",
  choices: [{ index: 0, delta, finish_reason: finish }],
});

http
  .createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      requests.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
      fs.writeFileSync("/tmp/kodo-mock-openai.json", JSON.stringify(requests, null, 2));
      const parsed = JSON.parse(body);
      if (process.env.MOCK_STATUS) {
        res.writeHead(Number(process.env.MOCK_STATUS), { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: `The model '${parsed.model}' does not exist`, type: "invalid_request_error", code: "model_not_found" } }));
        return;
      }
      const lastUser = [...parsed.messages].reverse().find((m: { role: string }) => m.role === "user")?.content ?? "";
      if (String(lastUser).includes("Fasse die bisherige Unterhaltung")) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(`data: ${JSON.stringify(chunk({ role: "assistant", content: "ZUSAMMENFASSUNG: hi.txt wurde angelegt." }))}\n\n`);
        res.write(`data: ${JSON.stringify(chunk({}, "stop"))}\n\n`);
        res.write(`data: ${JSON.stringify({ ...chunk({}), choices: [], usage: { prompt_tokens: 950, completion_tokens: 20 } })}\n\n`);
        res.end("data: [DONE]\n\n");
        return;
      }
      if (process.env.MOCK_OVERFLOW && !overflowed && parsed.messages.length > 3) {
        overflowed = true;
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "This model's maximum context length is 1000 tokens.", type: "invalid_request_error", code: "context_length_exceeded" } }));
        return;
      }
      const effort = parsed.reasoning_effort;
      const rule = process.env.MOCK_EFFORT;
      if (effort && rule) {
        const msg =
          rule === "unknown"
            ? "Unrecognized request argument supplied: reasoning_effort"
            : rule.split(",").includes(effort)
              ? null
              : `Invalid value for 'reasoning_effort': '${effort}'. Supported values are: ${rule}.`;
        if (msg) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: msg, type: "invalid_request_error", param: "reasoning_effort" } }));
          return;
        }
      }
      turn++;
      const events: object[] =
        turn % 2 === 1
          ? [
              chunk({ role: "assistant", reasoning_content: "Erst schauen, dann schreiben." }),
              chunk({ content: "Ich lege die Datei an." }),
              chunk({ tool_calls: [{ index: 0, id: "call_a", type: "function", function: { name: "list_dir", arguments: "" } }] }),
              chunk({ tool_calls: [{ index: 0, function: { arguments: '{"path":"."}' } }] }),
              chunk({ tool_calls: [{ index: 1, id: "call_b", type: "function", function: { name: "write_file", arguments: '{"path":"hi.txt",' } }] }),
              chunk({ tool_calls: [{ index: 1, function: { arguments: '"content":"Hallo von OpenAI\\n"}' } }] }),
              chunk({}, "tool_calls"),
            ]
          : [chunk({ role: "assistant", content: "Fertig: " }), chunk({ content: "`hi.txt` erstellt." }), chunk({}, "stop")];
      events.push({ ...chunk({}), choices: [], usage: { prompt_tokens: 900, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 300 } } });
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const e of events) res.write(`data: ${JSON.stringify(e)}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    });
  })
  .listen(4012, () => console.log("mock openai on :4012"));
