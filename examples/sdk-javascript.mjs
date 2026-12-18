/**
 * VeoBridge SDK usage examples (JavaScript / Node.js >= 20).
 *
 * The gateway speaks the OpenAI protocol, so the official `openai` package
 * works unchanged; the raw `fetch` examples below show the wire format too.
 *
 *   export VEOBRIDGE_API_KEY=sk-veobridge-...
 *   node examples/sdk-javascript.mjs
 */

const BASE = process.env.VEOBRIDGE_BASE ?? "http://localhost:8080/v1";
const KEY = process.env.VEOBRIDGE_API_KEY;
if (!KEY) {
  console.error("Set VEOBRIDGE_API_KEY (create one in the dashboard → API Keys).");
  process.exit(1);
}
const headers = { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };

// ── 1. Official OpenAI SDK (drop-in) ─────────────────────────────────
// import OpenAI from "openai";            // npm i openai
// const client = new OpenAI({ baseURL: BASE, apiKey: KEY });
// const stream = await client.chat.completions.create({
//   model: "gpt-sol",
//   messages: [{ role: "user", content: "Explain SSE in one sentence" }],
//   stream: true,
// });
// for await (const chunk of stream) {
//   process.stdout.write(chunk.choices[0]?.delta?.content ?? "");
// }

// ── 2. Chat, streaming over SSE (raw fetch) ──────────────────────────
async function chatStream(prompt, model = "gpt-sol") {
  const res = await fetch(`${BASE}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model,
      stream: true,
      stream_options: { include_usage: true },
      messages: [{ role: "user", content: prompt }],
    }),
  });
  if (!res.ok) throw new Error(`${res.status}: ${(await res.text()).slice(0, 300)}`);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let full = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split("\n\n");
    buffer = parts.pop() ?? "";
    for (const part of parts) {
      const line = part.split("\n").find((l) => l.startsWith("data: "));
      if (!line) continue;
      const data = line.slice(6);
      if (data === "[DONE]") continue;
      const chunk = JSON.parse(data);
      if (chunk.usage) console.log("\n[usage estimate]", chunk.usage);
      const delta = chunk.choices?.[0]?.delta?.content;
      if (delta) {
        full += delta;
        process.stdout.write(delta);
      }
    }
  }
  console.log();
  return full;
}

// ── 3. Conversation history (multi-turn) ─────────────────────────────
async function multiTurn() {
  const messages = [];
  for (const turn of ["Who wrote Frankenstein?", "In what year was the author born?"]) {
    messages.push({ role: "user", content: turn });
    const res = await fetch(`${BASE}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({ model: "kimi", messages }),
    });
    const json = await res.json();
    const answer = json.choices[0].message.content;
    messages.push({ role: "assistant", content: answer });
    console.log(`Q: ${turn}\nA: ${answer}\n`);
  }
}

// ── 4. Images (Nano Banana) ──────────────────────────────────────────
import { writeFileSync } from "node:fs";

async function generateImages(prompt, n = 1) {
  const res = await fetch(`${BASE}/images/generations`, {
    method: "POST",
    headers,
    body: JSON.stringify({ model: "nano-banana", prompt, n, size: "1024x1024" }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error?.message ?? `HTTP ${res.status}`);
  json.data.forEach((item, i) => {
    writeFileSync(`veobridge-image-${i}.png`, Buffer.from(item.b64_json, "base64"));
    console.log(`saved veobridge-image-${i}.png`);
  });
}

// ── 5. Video (Veo) — requires your veoaifree session cookies ─────────
import { readFile, writeFile } from "node:fs/promises";

async function generateVideo(prompt) {
  const job = await (await fetch(`${BASE}/videos`, {
    method: "POST",
    headers,
    body: JSON.stringify({ model: "veo-video", prompt, aspect_ratio: "16:9", quality: "720p" }),
  })).json();
  console.log("job:", job.id, job.status);

  for (;;) {
    await new Promise((r) => setTimeout(r, 10_000));
    const current = await (await fetch(`${BASE}/videos/${job.id}`, { headers })).json();
    console.log("status:", current.status, current.progress ?? "");
    if (current.status === "succeeded") {
      const video = await (await fetch(current.url)).arrayBuffer();
      await writeFile("veobridge-video.mp4", Buffer.from(video));
      console.log("saved veobridge-video.mp4 (download it promptly — upstream does not archive)");
      return;
    }
    if (current.status === "failed" || current.status === "cancelled") {
      console.error("ended:", current.status, current.error ?? "");
      return;
    }
  }
}

// ── 6. Text-to-speech ────────────────────────────────────────────────
async function speak(text, voice = "en-US-AriaNeural") {
  const res = await fetch(`${BASE}/audio/speech`, {
    method: "POST",
    headers,
    body: JSON.stringify({ model: "tts", input: text, voice, response_format: "mp3" }),
  });
  if (!res.ok) throw new Error((await res.text()).slice(0, 300));
  await writeFile("veobridge-speech.mp3", Buffer.from(await res.arrayBuffer()));
  console.log("saved veobridge-speech.mp3");
}

async function voices() {
  const res = await fetch(`${BASE}/audio/voices`, { headers });
  const { data } = await res.json();
  for (const v of data.slice(0, 5)) console.log(v.id, "—", v.name, `(${v.locale_name})`);
}

// ── main ─────────────────────────────────────────────────────────────
await chatStream("What is an OpenAI-compatible gateway, briefly?");
await multiTurn();
await voices();
await speak("VeoBridge is ready.", "Aria");
// await generateImages("a tiny robot planting a tree", 2);
// await generateVideo("timelapse of a city at night");  // needs session cookies
