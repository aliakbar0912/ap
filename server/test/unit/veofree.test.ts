import { describe, expect, it } from "vitest";
import { AnswerAssembler, buildChatPayload, classifyAdminAjax, parseSseData } from "../../src/upstream/veofree";
import { UpstreamProtocolError } from "../../src/upstream/types";

describe("buildChatPayload", () => {
  it("mirrors the upstream payload shape", () => {
    const payload = buildChatPayload([{ role: "user", content: "hello there" }], {
      displayName: "GPT-6.1 Sol",
      preference: "gpt6_1_sol",
      webSearch: false
    });
    expect(payload.query_str).toBe("hello there");
    expect(payload.prompt).toBe("hello there");
    expect(payload.model).toBe("GPT-6.1 Sol");
    expect(payload.model_preference).toBe("gpt6_1_sol");
    expect(payload.is_related).toBe(false);
    expect(payload.web_search).toBe(false);
    expect(typeof payload.frontend_uuid).toBe("string");
  });

  it("sends history and sets is_related for multi-turn conversations", () => {
    const payload = buildChatPayload(
      [
        { role: "user", content: "first question" },
        { role: "assistant", content: "first answer" },
        { role: "user", content: "second question" }
      ],
      { displayName: "Kimi K3", preference: "kimik3", webSearch: true }
    );
    expect(payload.is_related).toBe(true);
    expect(payload.web_search).toBe(true);
    const messages = payload.messages as Array<{ role: string; content: string }>;
    expect(messages).toEqual([
      { role: "user", content: "first question" },
      { role: "assistant", content: "first answer" },
      { role: "user", content: "second question" }
    ]);
    expect(payload.query_str).toBe("second question");
  });

  it("folds system prompts into the query (no upstream system slot)", () => {
    const payload = buildChatPayload(
      [
        { role: "system", content: "Be terse." },
        { role: "user", content: "hi" }
      ],
      { displayName: "X", preference: "x", webSearch: false }
    );
    expect(payload.query_str).toBe("Be terse.\n\nhi");
  });

  it("rejects image inputs with an explicit error", () => {
    expect(() =>
      buildChatPayload(
        [{ role: "user", content: [{ type: "text", text: "look" }, { type: "image_url", image_url: { url: "data:image/png;base64,xx" } }] }],
        { displayName: "X", preference: "x", webSearch: false }
      )
    ).toThrow(UpstreamProtocolError);
  });

  it("requires at least one user message", () => {
    expect(() =>
      buildChatPayload([{ role: "assistant", content: "only me" }], { displayName: "X", preference: "x", webSearch: false })
    ).toThrow(/user message/i);
  });
});

describe("AnswerAssembler (upstream SSE envelope semantics)", () => {
  it("assembles chunked answers via diff seeds and patches", () => {
    const assembler = new AnswerAssembler();
    // initial full-block
    assembler.update({ blocks: [{ markdown_block: { progress: "IN_PROGRESS", chunks: ["Hel"], answer: "Hel" } }] });
    expect(assembler.text()).toBe("Hel");
    // chunk seed via diff block
    assembler.update({ blocks: [{ diff_block: { field: "markdown_block", patches: [{ path: "", value: { chunks: ["Hel", "lo world"] } }] } }] });
    expect(assembler.text()).toBe("Hello world");
    // out-of-order patch
    assembler.update({ blocks: [{ diff_block: { field: "markdown_block", patches: [{ path: "/chunks/2", value: "!" }] } }] });
    expect(assembler.text()).toBe("Hello world!");
  });

  it("ignores non-answer diff fields and error events", () => {
    const assembler = new AnswerAssembler();
    expect(assembler.update({ error: "rate limited" })).toBe(false);
    expect(assembler.update({ blocks: [{ diff_block: { field: "some_widget", patches: [{ path: "", value: { chunks: ["x"] } }] } }] })).toBe(false);
    expect(assembler.text()).toBe("");
  });

  it("handles append-op patches", () => {
    const assembler = new AnswerAssembler();
    assembler.update({ blocks: [{ diff_block: { field: "markdown_block", patches: [{ path: "", value: "abc" }] } }] });
    assembler.update({ blocks: [{ diff_block: { field: "markdown_block", patches: [{ op: "append", value: "def" }] } }] });
    expect(assembler.text()).toBe("abcdef");
  });
});

describe("parseSseData", () => {
  it("extracts events and ignores [DONE]", () => {
    const events = parseSseData('event: message\ndata: {"a":1}\n\nevent: end_of_stream\ndata: {}\n\ndata: [DONE]\n\n');
    expect(events).toHaveLength(3);
    expect(events[0].event).toBe("message");
    expect(events[0].data).toEqual({ a: 1 });
    expect(events[1].event).toBe("end_of_stream");
    expect(events[2].data).toBeNull();
  });
});

describe("classifyAdminAjax", () => {
  it("classifies upstream responses like the site's frontend", () => {
    expect(classifyAdminAjax("")).toEqual({ kind: "empty" });
    expect(classifyAdminAjax("  ")).toEqual({ kind: "empty" });
    expect(classifyAdminAjax("Generation is In Progress, wait")).toEqual({ kind: "busy", message: "Generation is In Progress, wait" });
    expect(classifyAdminAjax("Rate Limit exceeded")).toEqual({ kind: "rate_limited", message: "Rate Limit exceeded" });
    expect(classifyAdminAjax("Error: generation failed")).toEqual({ kind: "error", message: "Error: generation failed" });
    expect(classifyAdminAjax("start:handle-123")).toEqual({ kind: "data", data: "start:handle-123" });
    expect(classifyAdminAjax("https://cdn.example/video/abc.mp4")).toEqual({ kind: "data", data: "https://cdn.example/video/abc.mp4" });
    expect(classifyAdminAjax("AAAA,BBBB").kind).toBe("data");
  });

  it("identifies WAF/IP blocks (Apache 404 on admin-ajax POST) with actionable guidance", () => {
    const apache404 = '<!DOCTYPE HTML PUBLIC "-//IETF//DTD HTML 2.0//EN">\n<html><head>\n<title>404 Not Found</title></head><body>\n<h1>Not Found</h1>\n<address>Apache/2.4.41 Server</address></body></html>';
    const out = classifyAdminAjax(apache404);
    expect(out.kind).toBe("error");
    expect(out.message).toMatch(/WAF/i);
    expect(out.message).toMatch(/residential|session cookies/i);
  });

  it("keeps the generic message for non-Apache HTML error pages", () => {
    const out = classifyAdminAjax("<html><body><h1>502 Bad Gateway</h1></body></html>");
    expect(out.kind).toBe("error");
    expect(out.message).toMatch(/HTML error page/i);
    expect(out.message).not.toMatch(/WAF/i);
  });
});
