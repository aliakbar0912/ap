#!/usr/bin/env python3
"""
VeoBridge SDK usage examples (Python).

Requires an API key created in the VeoBridge dashboard (API Keys page).
The gateway speaks the OpenAI protocol, so the official `openai` package
works unchanged; the raw `requests` examples show the wire format too.
"""

import json
import os

import requests  # pip install requests

BASE = os.environ.get("VEOBRIDGE_BASE", "http://localhost:8080/v1")
KEY = os.environ["VEOBRIDGE_API_KEY"]  # sk-veobridge-...
HEADERS = {"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"}

# ── 1. Using the official OpenAI SDK (drop-in) ────────────────────────
# from openai import OpenAI  # pip install openai
# client = OpenAI(base_url=BASE, api_key=KEY)
# stream = client.chat.completions.create(
#     model="gpt-sol",
#     messages=[{"role": "user", "content": "Explain SSE in one sentence"}],
#     stream=True,
# )
# for chunk in stream:
#     delta = chunk.choices[0].delta.content
#     if delta:
#         print(delta, end="", flush=True)

# ── 2. Chat completions, streaming (raw) ──────────────────────────────
def chat_stream(prompt: str, model: str = "gpt-sol") -> str:
    text = ""
    with requests.post(
        f"{BASE}/chat/completions",
        headers=HEADERS,
        json={
            "model": model,
            "stream": True,
            "stream_options": {"include_usage": True},
            "messages": [
                {"role": "system", "content": "Answer in one short paragraph."},
                {"role": "user", "content": prompt},
            ],
        },
        stream=True,
        timeout=180,
    ) as res:
        res.raise_for_status()
        for line in res.iter_lines(decode_unicode=True):
            if not line or not line.startswith("data: "):
                continue
            data = line[6:]
            if data == "[DONE]":
                break
            payload = json.loads(data)
            if payload.get("usage"):
                print(f"\n[usage estimate: {payload['usage']}]")
                continue
            delta = payload["choices"][0]["delta"].get("content")
            if delta:
                text += delta
                print(delta, end="", flush=True)
    print()
    return text


# ── 3. Conversation history ───────────────────────────────────────────
def multi_turn():
    messages = []
    for turn in ("Who wrote Frankenstein?", "In what year was the author born?"):
        messages.append({"role": "user", "content": turn})
        res = requests.post(f"{BASE}/chat/completions", headers=HEADERS,
                            json={"model": "kimi", "messages": messages}, timeout=180)
        res.raise_for_status()
        answer = res.json()["choices"][0]["message"]["content"]
        messages.append({"role": "assistant", "content": answer})
        print(f"Q: {turn}\nA: {answer}\n")


# ── 4. Images (Nano Banana) ───────────────────────────────────────────
def generate_images(prompt: str, n: int = 1):
    res = requests.post(f"{BASE}/images/generations", headers=HEADERS,
                        json={"model": "nano-banana", "prompt": prompt, "n": n,
                              "size": "1024x1792", "response_format": "b64_json"},
                        timeout=300)
    res.raise_for_status()
    import base64
    for i, item in enumerate(res.json()["data"]):
        out = f"veobridge-image-{i}.png"
        with open(out, "wb") as fh:
            fh.write(base64.b64decode(item["b64_json"]))
        print(f"saved {out}")


# ── 5. Video (Veo) — requires your veoaifree session cookies in Accounts ──
def generate_video(prompt: str):
    job = requests.post(f"{BASE}/videos", headers=HEADERS,
                        json={"model": "veo-video", "prompt": prompt,
                              "aspect_ratio": "16:9", "quality": "720p"},
                        timeout=60).json()
    job_id = job["id"]
    print("job:", job_id, job["status"])
    import time
    while True:
        job = requests.get(f"{BASE}/videos/{job_id}", headers=HEADERS, timeout=60).json()
        print("status:", job["status"], job.get("progress") or "")
        if job["status"] in ("succeeded", "failed", "cancelled"):
            if job["status"] == "succeeded":
                url = job["url"]
                data = requests.get(url, timeout=120).content
                with open("veobridge-video.mp4", "wb") as fh:
                    fh.write(data)
                print("saved veobridge-video.mp4")
            else:
                print("failed:", job.get("error"))
            return
        time.sleep(10)


# ── 6. Text-to-speech ────────────────────────────────────────────────
def speak(text: str, voice: str = "en-US-AriaNeural"):
    res = requests.post(f"{BASE}/audio/speech", headers=HEADERS,
                        json={"model": "tts", "input": text, "voice": voice,
                              "response_format": "mp3"},
                        timeout=180)
    res.raise_for_status()
    with open("veobridge-speech.mp3", "wb") as fh:
        fh.write(res.content)
    print("saved veobridge-speech.mp3")


def voices():
    res = requests.get(f"{BASE}/audio/voices", headers=HEADERS, timeout=60)
    for v in res.json()["data"][:5]:
        print(v["id"], "—", v["name"], f"({v['locale_name']})")


if __name__ == "__main__":
    chat_stream("What is an OpenAI-compatible gateway, briefly?")
    multi_turn()
    voices()
    speak("VeoBridge is ready.", voice="Aria")
    # generate_images("a tiny robot planting a tree", n=2)
    # generate_video("timelapse of a city at night")   # needs session cookies
