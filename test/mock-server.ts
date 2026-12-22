// Minimal mock of the streaming Messages API for offline end-to-end tests.
// Turn 1: assistant thinks, says something and calls list_dir + write_file in parallel.
// Turn 2: assistant answers with text and ends the turn.
// Usage: node test/mock-server.ts  (listens on :4011, logs request bodies to /tmp/kodo-mock-requests.json)
import http from "node:http";
import fs from "node:fs";

const requests: unknown[] = [];
let turn = 0;

function sse(res: http.ServerResponse, events: object[]) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const e of events) res.write(`event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`);
  res.end();
}

const msg = (id: string) => ({
  type: "message_start",
  message: { id, type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1200, output_tokens: 1, cache_read_input_tokens: 800, cache_creation_input_tokens: 0 } },
});

http
  .createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      requests.push({ url: req.url, headers: { beta: req.headers["anthropic-beta"] }, body: JSON.parse(body) });
      fs.writeFileSync("/tmp/kodo-mock-requests.json", JSON.stringify(requests, null, 2));
      turn++;
      if (turn % 2 === 1) {
        const input1 = JSON.stringify({ path: "." });
        const input2 = JSON.stringify({ path: "hello.txt", content: "Hallo von kodo\n" });
        sse(res, [
          msg("msg_1"),
          { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Ich schaue mir das Projekt an." } },
          { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig" } },
          { type: "content_block_stop", index: 0 },
          { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Ich lege die Datei an." } },
          { type: "content_block_stop", index: 1 },
          { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "toolu_1", name: "list_dir", input: {} } },
          { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: input1 } },
          { type: "content_block_stop", index: 2 },
          { type: "content_block_start", index: 3, content_block: { type: "tool_use", id: "toolu_2", name: "write_file", input: {} } },
          { type: "content_block_delta", index: 3, delta: { type: "input_json_delta", partial_json: input2.slice(0, 20) } },
          { type: "content_block_delta", index: 3, delta: { type: "input_json_delta", partial_json: input2.slice(20) } },
          { type: "content_block_stop", index: 3 },
          { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 90 } },
          { type: "message_stop" },
        ]);
      } else {
        sse(res, [
          msg("msg_2"),
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Fertig: `hello.txt` wurde erstellt." } },
          { type: "content_block_stop", index: 0 },
          { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 12 } },
          { type: "message_stop" },
        ]);
      }
    });
  })
  .listen(4011, () => console.log("mock on :4011"));
