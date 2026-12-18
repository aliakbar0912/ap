import { describe, expect, it } from "vitest";
import {
  extractThemeConfigUrl,
  parseAjaxObject,
  parseChatConfig,
  parseModelRegistry,
  parseVoices,
  VoiceEntry
} from "../../src/upstream/discovery";

// Fixtures mirror the real upstream HTML/JS captured during research.
const CHAT_PAGE_HTML = `<!doctype html>
<script>
window.VEO_CHAT_CONFIG = {
  proxyUrl:          "https:\\/\\/veoaifree.com\\/wp-content\\/themes\\/really-simple-child\\/veo-proxy.php",
  historyUrl:        "https:\\/\\/veoaifree.com\\/wp-content\\/themes\\/really-simple-child\\/chat-history.php",
  isLoggedIn:        false,
  loginUrl:          "https:\\/\\/veoaifree.com\\/wp-login.php",
  chatBaseUrl:       "https:\\/\\/veoaifree.com\\/chatgpt\\/c\\/",
  homeUrl:           "https:\\/\\/veoaifree.com\\/chatgpt\\/",
  initialChatUuid:   null,
  currentUserName:   "",
  defaultModelId:    "gpt-sol",
  modelOrder:        ["gpt-sol","gpt-terra","claude-sonnet","claude-opus","gemini","gemini_pro","kimi","glm","grok","nemotron"]
};
</script>
<script src="https://veoaifree.com/wp-content/themes/really-simple-child/ai-chat/veo-chat-config.js?v=1797627985"></script>`;

const CONFIG_JS = `window.VeoChat = window.VeoChat || {};
(function (VC) {
VC.models = {
MODELS: [
    { id: 'gpt-sol',       label: 'GPT-6.1 Sol',       preference: 'gpt6_1_sol',          thinkingPreference: 'gpt6_1_sol_thinking',      badge: 'New', icon: 'hexagon', description: 'OpenAI model' },
    { id: 'glm',           label: 'GLM 5.3',           preference: 'glm_5_3_thinking',    thinkingPreference: 'glm_5_3_thinking',         badge: null,  icon: 'cube',    description: "Z.ai's model" },
    { id: 'nemotron',      label: 'Nemotron 3 Ultra',  preference: 'nv_nemotron_3_ultra', thinkingPreference: null,                       badge: null,  icon: 'plus',    description: 'NVIDIA model' }
  ],
};
})(window.VeoChat);`;

const GENERATOR_PAGE_HTML = `<script id="child-logic-script-js-extra">
var ajax_object = {"ajax_url":"https:\\/\\/veoaifree.com\\/wp-admin\\/admin-ajax.php","nonce":"bf7852d774"};
</script>`;

const TTS_PAGE_HTML = `const freeVoicesRaw = [
    {ShortName:"af-ZA-AdriNeural",      DisplayName:"Adri",                Gender:"Female", Locale:"af-ZA", LocaleName:"Afrikaans (South Africa)"},
    {ShortName:"en-US-AriaNeural",      DisplayName:"Aria",                Gender:"Female", Locale:"en-US", LocaleName:"English (United States)"},
    {ShortName:"en-US-GuyNeural",       DisplayName:"Guy",                 Gender:"Male",   Locale:"en-US", LocaleName:"English (United States)"}
];`;

describe("discovery parsers", () => {
  it("parses the injected chat config with unescaped URLs", () => {
    const cfg = parseChatConfig(CHAT_PAGE_HTML);
    expect(cfg).not.toBeNull();
    expect(cfg!.proxyUrl).toBe("https://veoaifree.com/wp-content/themes/really-simple-child/veo-proxy.php");
    expect(cfg!.historyUrl).toBe("https://veoaifree.com/wp-content/themes/really-simple-child/chat-history.php");
    expect(cfg!.isLoggedIn).toBe(false);
    expect(cfg!.defaultModelId).toBe("gpt-sol");
    expect(cfg!.modelOrder).toEqual(["gpt-sol", "gpt-terra", "claude-sonnet", "claude-opus", "gemini", "gemini_pro", "kimi", "glm", "grok", "nemotron"]);
  });

  it("detects logged-in state", () => {
    const cfg = parseChatConfig(CHAT_PAGE_HTML.replace("isLoggedIn:        false", "isLoggedIn:        true"));
    expect(cfg!.isLoggedIn).toBe(true);
  });

  it("extracts model registry entries including null thinking prefs", () => {
    const entries = parseModelRegistry(CONFIG_JS);
    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({ id: "gpt-sol", label: "GPT-6.1 Sol", preference: "gpt6_1_sol", thinkingPreference: "gpt6_1_sol_thinking" });
    expect(entries[1].label).toBe("GLM 5.3");
    expect(entries[2].thinkingPreference).toBeNull();
  });

  it("parses the admin-ajax object with nonce", () => {
    const ajax = parseAjaxObject(GENERATOR_PAGE_HTML);
    expect(ajax).toEqual({ ajaxUrl: "https://veoaifree.com/wp-admin/admin-ajax.php", nonce: "bf7852d774" });
    expect(parseAjaxObject("<p>no config here</p>")).toBeNull();
  });

  it("finds the theme config script URL", () => {
    expect(extractThemeConfigUrl(CHAT_PAGE_HTML, "https://veoaifree.com")).toBe(
      "https://veoaifree.com/wp-content/themes/really-simple-child/ai-chat/veo-chat-config.js?v=1797627985"
    );
    expect(extractThemeConfigUrl("<p>none</p>", "https://veoaifree.com")).toBeNull();
  });

  it("parses the TTS voice catalog with unquoted keys", () => {
    const voices = parseVoices(TTS_PAGE_HTML) as VoiceEntry[];
    expect(voices).toHaveLength(3);
    expect(voices[0].ShortName).toBe("af-ZA-AdriNeural");
    expect(voices[1]).toMatchObject({ ShortName: "en-US-AriaNeural", DisplayName: "Aria", Locale: "en-US" });
    expect(parseVoices("<p>none</p>")).toEqual([]);
  });
});
