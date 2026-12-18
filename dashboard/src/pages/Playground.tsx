import React, { useEffect, useRef, useState } from "react";
import { api, post, streamChat } from "../lib/api";
import { Badge, Card, Icon, PageHeader, Spinner, useToast } from "../components/ui";

interface ModelRow {
  id: string;
  family: string;
  display_name: string;
  enabled: number;
  capabilities: string;
}
interface KeyRow {
  id: string;
  name: string;
  prefix: string;
  revoked: number;
}
interface Msg {
  role: "user" | "assistant";
  content: string;
}

export default function Playground() {
  const [models, setModels] = useState<ModelRow[]>([]);
  const [keys, setKeys] = useState<KeyRow[]>([]);
  const [modelId, setModelId] = useState("");
  const [thinking, setThinking] = useState(false);
  const [webSearch, setWebSearch] = useState(false);
  const [system, setSystem] = useState("");
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<Msg[]>([]);
  const [busy, setBusy] = useState(false);
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [keySource, setKeySource] = useState<string>("");
  const [pastedKey, setPastedKey] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const toast = useToast();

  useEffect(() => {
    (async () => {
      const [m, k] = await Promise.all([api<{ data: ModelRow[] }>("/models"), api<{ data: KeyRow[] }>("/keys")]);
      const chatModels = m.data.filter((r) => r.family === "chat" && r.enabled === 1);
      setModels(chatModels);
      setKeys(k.data.filter((x) => !x.revoked));
      if (chatModels.length) setModelId(chatModels[0].id);
    })();
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, busy]);

  const createTempKey = async () => {
    try {
      const res = await post<any>("/keys", { name: "playground-temporary" });
      setApiKey(res.key);
      setKeySource("playground-temporary (in-memory only)");
      toast("success", "Temporary key created for this session");
    } catch (err: any) {
      toast("error", err?.message ?? "Key creation failed");
    }
  };

  const send = async () => {
    const text = input.trim();
    if (!text || busy) return;
    let key = apiKey;
    if (!key && pastedKey.trim()) {
      key = pastedKey.trim();
      setKeySource("pasted key");
    }
    if (!key) {
      toast("error", "Create a temporary playground key or paste an existing API key first.");
      return;
    }
    const effectiveModel = thinking && models.find((m) => m.id === modelId)?.capabilities.includes('"thinking":true') ? `${modelId}-thinking` : modelId;
    const history: Msg[] = [...messages, { role: "user", content: text }];
    setMessages(history);
    setInput("");
    setBusy(true);
    const controller = new AbortController();
    abortRef.current = controller;
    let acc = "";
    setMessages((m) => [...m, { role: "assistant", content: "" }]);
    try {
      await streamChat(
        key,
        { model: effectiveModel, web_search: webSearch, messages: [...(system ? [{ role: "system", content: system }] : []), ...history.map((m) => ({ role: m.role, content: m.content }))] },
        (delta) => {
          acc += delta;
          setMessages((m) => {
            const copy = [...m];
            copy[copy.length - 1] = { role: "assistant", content: acc };
            return copy;
          });
        },
        controller.signal
      );
    } catch (err: any) {
      if (err?.name !== "AbortError") {
        toast("error", err?.message ?? "Stream failed");
        setMessages((m) => {
          const copy = [...m];
          if (copy.length && copy[copy.length - 1].role === "assistant" && !copy[copy.length - 1].content) {
            copy[copy.length - 1] = { role: "assistant", content: `⚠ ${err?.message ?? "Request failed"}` };
          }
          return copy;
        });
      }
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  };

  const stop = () => {
    abortRef.current?.abort();
    setBusy(false);
  };

  const chatModels = models;

  return (
    <div className="flex flex-col h-[calc(100vh-11rem)] min-h-[560px]">
      <PageHeader title="Model Playground" subtitle="Chat with any discovered model through your own gateway — exactly the request your clients will make." />

      <Card className="p-4 mb-4">
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="block text-[11px] font-medium text-zinc-400 mb-1.5">Model</label>
            <select className="input-base" value={modelId} onChange={(e) => setModelId(e.target.value)}>
              {chatModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.display_name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-zinc-400 mb-1.5">API key</label>
            <div className="flex gap-2">
              <input className="input-base font-mono text-xs" type="password" placeholder="sk-veobridge-…" value={pastedKey} onChange={(e) => setPastedKey(e.target.value)} disabled={Boolean(apiKey)} />
              <button className="btn-ghost text-xs whitespace-nowrap" onClick={createTempKey} disabled={Boolean(apiKey)}>
                Temp key
              </button>
            </div>
            {keySource && <div className="text-[10px] text-mint mt-1">Using: {keySource}</div>}
          </div>
          <div>
            <label className="block text-[11px] font-medium text-zinc-400 mb-1.5">System prompt (merged into upstream prompt)</label>
            <input className="input-base" placeholder="Optional" value={system} onChange={(e) => setSystem(e.target.value)} />
          </div>
          <div className="flex items-end gap-4">
            <label className="flex items-center gap-2 text-xs text-zinc-300">
              <input type="checkbox" className="accent-[#6366f1]" checked={thinking} onChange={(e) => setThinking(e.target.checked)} /> Thinking
            </label>
            <label className="flex items-center gap-2 text-xs text-zinc-300">
              <input type="checkbox" className="accent-[#6366f1]" checked={webSearch} onChange={(e) => setWebSearch(e.target.checked)} /> Web search
            </label>
          </div>
        </div>
      </Card>

      <Card className="flex-1 flex flex-col min-h-0 p-0 overflow-hidden">
        <div ref={scrollRef} className="flex-1 overflow-y-auto p-5 space-y-4">
          {messages.length === 0 && (
            <div className="text-center text-sm text-zinc-500 py-10">
              <div className="text-zinc-600 mb-1">Nothing sent yet</div>
              Pick a model, provide a key, and send a message. Streaming uses the same SSE format as the OpenAI API.
            </div>
          )}
          {messages.map((m, i) => (
            <div key={i} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"} animate-fade-in`}>
              <div
                className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap break-words ${
                  m.role === "user" ? "bg-accent/20 border border-accent/30 text-zinc-100" : "bg-white/[0.05] border border-white/[0.08] text-zinc-200"
                }`}
              >
                {m.content || (busy && i === messages.length - 1 ? <span className="inline-flex gap-1"><span className="typing-dot w-1.5 h-1.5 rounded-full bg-zinc-400 inline-block" /><span className="typing-dot w-1.5 h-1.5 rounded-full bg-zinc-400 inline-block" style={{ animationDelay: "0.15s" }} /><span className="typing-dot w-1.5 h-1.5 rounded-full bg-zinc-400 inline-block" style={{ animationDelay: "0.3s" }} /></span> : "")}
              </div>
            </div>
          ))}
        </div>
        <div className="border-t border-white/[0.06] p-4 flex items-end gap-3">
          <textarea
            className="input-base resize-none max-h-40"
            rows={2}
            placeholder="Send a message…"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
          />
          {busy ? (
            <button className="btn-danger !px-4" onClick={stop}>
              <Icon name="stop" className="w-4 h-4" /> Stop
            </button>
          ) : (
            <button className="btn-primary !px-4" onClick={send} disabled={!input.trim()}>
              <Icon name="send" className="w-4 h-4" /> Send
            </button>
          )}
        </div>
      </Card>
      <div className="mt-2 flex items-center gap-2 text-[11px] text-zinc-600">
        <Badge tone="neutral">upstream truth</Badge>
        veoaifree chat models do not support tool calling or image input; requests asking for them return a clear 400 error instead of silently degrading.
      </div>
    </div>
  );
}
