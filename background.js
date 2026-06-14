const DEFAULT_SETTINGS = {
  enabled: true,
  voiceLocale: "en-US",
  speechRate: 1
};

const MAX_TEXT_LENGTH = 500;
const MENU_ID = "linguapop-translate-selection";
const RETRY_DELAYS = [0, 600, 1600];

chrome.runtime.onInstalled.addListener(async () => {
  const stored = await chrome.storage.local.get(DEFAULT_SETTINGS);
  await chrome.storage.local.set({
    enabled: stored.enabled,
    voiceLocale: stored.voiceLocale,
    speechRate: stored.speechRate
  });

  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: "使用 LinguaPop 翻译“%s”",
      contexts: ["selection"]
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID || !tab?.id || !info.selectionText) {
    return;
  }

  chrome.tabs.sendMessage(tab.id, {
    type: "SHOW_TRANSLATION_FOR_SELECTION",
    text: info.selectionText
  }).catch(() => {
    // Browser internal pages do not allow content scripts.
  });
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  handleMessage(message)
    .then(sendResponse)
    .catch((error) => {
      sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : "请求失败，请稍后重试。"
      });
    });

  return true;
});

async function handleMessage(message) {
  switch (message?.type) {
    case "TRANSLATE_TEXT":
      return translateText(message.text);
    case "LOOKUP_WORD":
      return lookupWord(message.word);
    case "GET_SETTINGS":
      return {
        ok: true,
        settings: await chrome.storage.local.get(DEFAULT_SETTINGS)
      };
    case "UPDATE_SETTINGS":
      return updateSettings(message.settings);
    default:
      return { ok: false, error: "未知请求。" };
  }
}

function normalizeText(value) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

async function translateText(value) {
  const text = normalizeText(value);
  if (!text) {
    return { ok: false, error: "请先选中英文内容。" };
  }
  if (text.length > MAX_TEXT_LENGTH) {
    return { ok: false, error: `一次最多翻译 ${MAX_TEXT_LENGTH} 个字符。` };
  }

  const url = new URL("https://api.mymemory.translated.net/get");
  url.searchParams.set("q", text);
  url.searchParams.set("langpair", "en|zh-CN");

  const response = await fetchWithRetry(url.toString(), 10000);
  if (!response.ok) {
    throw new Error("翻译服务暂时不可用，请稍后重试。");
  }

  const data = await response.json();
  const translation = data?.responseData?.translatedText?.trim();
  if (!translation || data?.responseStatus >= 400) {
    throw new Error(data?.responseDetails || "没有获得有效翻译结果。");
  }

  return { ok: true, translation };
}

async function lookupWord(value) {
  const word = normalizeText(value).toLowerCase();
  if (!/^[a-z]+(?:['-][a-z]+)*$/i.test(word)) {
    return { ok: false, error: "不是可查询的英文单词。" };
  }

  const url = `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`;
  const response = await fetchWithRetry(url, 8000);
  if (!response.ok) {
    return { ok: false, error: "未找到音标。" };
  }

  const entries = await response.json();
  const entry = Array.isArray(entries) ? entries[0] : null;
  const phonetic =
    entry?.phonetic ||
    entry?.phonetics?.find((item) => item?.text)?.text ||
    "";

  return { ok: true, phonetic };
}

async function updateSettings(value) {
  const next = {};
  if (typeof value?.enabled === "boolean") {
    next.enabled = value.enabled;
  }
  if (["en-US", "en-GB"].includes(value?.voiceLocale)) {
    next.voiceLocale = value.voiceLocale;
  }
  if ([0.75, 1, 1.25].includes(Number(value?.speechRate))) {
    next.speechRate = Number(value.speechRate);
  }

  await chrome.storage.local.set(next);
  return {
    ok: true,
    settings: await chrome.storage.local.get(DEFAULT_SETTINGS)
  };
}

async function fetchWithTimeout(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new Error("请求超时，请检查网络后重试。");
    }
    throw new Error("网络连接失败，请检查网络后重试。");
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWithRetry(url, timeoutMs) {
  let lastError;

  for (const delay of RETRY_DELAYS) {
    if (delay) {
      await wait(delay);
    }

    try {
      const response = await fetchWithTimeout(url, timeoutMs);
      if (response.ok || response.status < 500) {
        return response;
      }
      lastError = new Error("服务暂时不可用，请稍后重试。");
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError || new Error("网络连接失败，请检查网络后重试。");
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
