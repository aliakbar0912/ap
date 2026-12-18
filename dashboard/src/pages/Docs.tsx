import React from "react";
import { Badge, Card, PageHeader } from "../components/ui";

const ENDPOINTS = [
  {
    method: "GET",
    path: "/v1/models",
    desc: "List currently discovered, enabled models (OpenAI list shape with metadata.capabilities).",
    curl: `curl http://localhost:8080/v1/models \\
  -H "Authorization: Bearer sk-veobridge-..."`
  },
  {
    method: "POST",
    path: "/v1/chat/completions",
    desc: "OpenAI chat completions. Streaming (SSE), conversation history and web_search supported on veoaifree chat models. Tool calling requires an openai_compatible provider model.",
    curl: `curl http://localhost:8080/v1/chat/completions \\
  -H "Authorization: Bearer sk-veobridge-..." \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "gpt-sol",
    "stream": true,
    "messages": [{"role":"user","content":"Explain SSE in one paragraph"}]
  }'`
  },
  {
    method: "POST",
    path: "/v1/images/generations",
    desc: "Nano Banana image generation. n=1..4 variations; size maps to portrait/landscape/square upstream aspect ratios. Returns b64_json (default) or data-URI url.",
    curl: `curl http://localhost:8080/v1/images/generations \\
  -H "Authorization: Bearer sk-veobridge-..." \\
  -H "Content-Type: application/json" \\
  -d '{"model":"nano-banana","prompt":"a tiny robot planting a tree","n":2,"size":"1024x1024"}'`
  },
  {
    method: "POST",
    path: "/v1/videos",
    desc: "Create a Veo video job (async). Returns a job object with status queued → processing → succeeded/failed. aspect_ratio 9:16|16:9, quality 720p|1080p, n = variations.",
    curl: `curl http://localhost:8080/v1/videos \\
  -H "Authorization: Bearer sk-veobridge-..." \\
  -H "Content-Type: application/json" \\
  -d '{"model":"veo-video","prompt":"timelapse of a city at night","aspect_ratio":"16:9","quality":"720p"}'`
  },
  {
    method: "GET",
    path: "/v1/videos/:id",
    desc: "Poll a video job. When succeeded, the response contains url pointing at the upstream-hosted video file (the upstream does not archive renders — download promptly).",
    curl: `curl http://localhost:8080/v1/videos/vid_ab12cd34ef56ab12cd34 \\
  -H "Authorization: Bearer sk-veobridge-..."`
  },
  {
    method: "DELETE",
    path: "/v1/videos/:id",
    desc: "Cancel a queued/processing video job.",
    curl: `curl -X DELETE http://localhost:8080/v1/videos/vid_ab12cd34ef56ab12cd34 \\
  -H "Authorization: Bearer sk-veobridge-..."`
  },
  {
    method: "POST",
    path: "/v1/audio/speech",
    desc: "Text-to-speech. input ≤ 10,000 chars. voice accepts the upstream neural ShortName (e.g. en-US-AriaNeural), a display name, or OpenAI voice aliases (alloy, echo, ...). response_format: mp3 only (verified upstream format).",
    curl: `curl http://localhost:8080/v1/audio/speech \\
  -H "Authorization: Bearer sk-veobridge-..." \\
  -H "Content-Type: application/json" \\
  -d '{"model":"tts","input":"Welcome to VeoBridge.","voice":"en-US-AriaNeural"}' \\
  --output speech.mp3`
  },
  {
    method: "GET",
    path: "/v1/audio/voices",
    desc: "VeoBridge extension: list the neural voice catalog scraped from the upstream TTS page.",
    curl: `curl http://localhost:8080/v1/audio/voices \\
  -H "Authorization: Bearer sk-veobridge-..."`
  }
];

export default function Docs() {
  return (
    <div>
      <PageHeader
        title="API Documentation"
        subtitle="Your gateway speaks the OpenAI protocol. Point any OpenAI SDK at the base URL below and authenticate with your VeoBridge key."
      />

      <Card className="p-5 mb-6">
        <h2 className="text-sm font-semibold text-zinc-200 mb-3">Quick start</h2>
        <div className="space-y-3 text-xs text-zinc-400">
          <div className="rounded-xl bg-black/40 border border-white/[0.06] p-4 font-mono text-[11px] text-zinc-300 leading-relaxed">
            base_url = http://localhost:8080/v1
            <br />
            api_key = sk-veobridge-… (API Keys page)
          </div>
          <ul className="list-disc pl-5 space-y-1.5 leading-relaxed">
            <li>Authentication: <span className="font-mono">Authorization: Bearer sk-veobridge-…</span> or <span className="font-mono">x-api-key</span>.</li>
            <li>Streaming: <span className="font-mono">"stream": true</span> returns standard OpenAI SSE chunks ending with <span className="font-mono">[DONE]</span>.</li>
            <li>Token usage is an estimate for veoaifree models (the upstream does not report counts); provider-account models return real usage when available.</li>
            <li>System prompts are folded into the user prompt for veoaifree chat models (no upstream system slot).</li>
            <li>Unsupported capabilities (image input, tools on veofree models) return explicit 400 errors — never silent degradation.</li>
          </ul>
        </div>
      </Card>

      <div className="space-y-4">
        {ENDPOINTS.map((e) => (
          <Card key={e.path + e.method} className="p-5">
            <div className="flex items-center gap-3 flex-wrap mb-2">
              <Badge tone={e.method === "GET" ? "success" : e.method === "DELETE" ? "danger" : "accent"}>{e.method}</Badge>
              <span className="font-mono text-sm text-white">{e.path}</span>
            </div>
            <p className="text-xs text-zinc-400 leading-relaxed mb-3 max-w-3xl">{e.desc}</p>
            <pre className="rounded-xl bg-black/40 border border-white/[0.06] p-4 font-mono text-[11px] text-zinc-300 overflow-x-auto leading-relaxed">{e.curl}</pre>
          </Card>
        ))}
      </div>

      <Card className="p-5 mt-6">
        <h2 className="text-sm font-semibold text-zinc-200 mb-3">Model IDs</h2>
        <div className="text-xs text-zinc-400 leading-relaxed space-y-2">
          <p>
            Chat: <span className="font-mono">gpt-sol</span>, <span className="font-mono">claude-sonnet</span>, <span className="font-mono">claude-opus</span>,{" "}
            <span className="font-mono">gemini-flash</span>, <span className="font-mono">kimi</span>, <span className="font-mono">glm</span>,{" "}
            <span className="font-mono">grok</span>, <span className="font-mono">nemotron</span> — thinking variants where the upstream publishes them: append{" "}
            <span className="font-mono">-thinking</span> (e.g. <span className="font-mono">gpt-sol-thinking</span>). Always fetch <span className="font-mono">/v1/models</span> for the live list.
          </p>
          <p>
            Image: <span className="font-mono">nano-banana</span> · Video: <span className="font-mono">veo-video</span> · TTS: <span className="font-mono">tts</span>
          </p>
          <p>Disabled/unavailable (advertised upstream, no published protocol mapping): <span className="font-mono">gpt-terra</span>, <span className="font-mono">gemini_pro</span>, <span className="font-mono">seedance-video</span> — see the model support report in <span className="font-mono">docs/MODEL_SUPPORT.md</span>.</p>
        </div>
      </Card>
    </div>
  );
}
