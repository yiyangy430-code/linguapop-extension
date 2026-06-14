(() => {
  const HOST_ID = "linguapop-extension-root";
  const MAX_TEXT_LENGTH = 500;
  const DEFAULT_SETTINGS = {
    enabled: true,
    voiceLocale: "en-US",
    speechRate: 1
  };

  let settings = { ...DEFAULT_SETTINGS };
  let selectedText = "";
  let selectionRect = null;
  let requestId = 0;
  let retryWhenOnline = false;
  let activeSpeakButton = null;

  const host = document.createElement("div");
  host.id = HOST_ID;
  const shadow = host.attachShadow({ mode: "closed" });
  const stylesheet = document.createElement("link");
  stylesheet.rel = "stylesheet";
  stylesheet.href = chrome.runtime.getURL("content.css");
  shadow.append(stylesheet);

  const launcher = document.createElement("button");
  launcher.className = "linguapop-launcher";
  launcher.type = "button";
  launcher.title = "翻译选中的英文";
  launcher.setAttribute("aria-label", "翻译选中的英文");
  launcher.textContent = "译";

  const card = document.createElement("section");
  card.className = "linguapop-card";
  card.setAttribute("aria-live", "polite");
  card.innerHTML = `
    <header class="card-header">
      <strong>LinguaPop</strong>
      <button class="icon-button close-button" type="button" aria-label="关闭">×</button>
    </header>
    <div class="card-body"></div>
  `;

  shadow.append(launcher, card);
  document.documentElement.append(host);

  const cardBody = card.querySelector(".card-body");
  const closeButton = card.querySelector(".close-button");

  getSettings();

  document.addEventListener("mouseup", handleSelectionEnd, true);
  document.addEventListener("keyup", handleKeyboardSelection, true);
  document.addEventListener("mousedown", handleOutsideClick, true);
  document.addEventListener("keydown", handleKeydown, true);
  window.addEventListener("scroll", hideLauncher, true);
  window.addEventListener("resize", closeAll);
  window.addEventListener("online", handleOnline);

  launcher.addEventListener("click", (event) => {
    event.stopPropagation();
    showTranslation(selectedText, selectionRect);
  });
  closeButton.addEventListener("click", closeAll);

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === "SHOW_TRANSLATION_FOR_SELECTION") {
      const text = normalizeText(message.text);
      if (text) {
        selectedText = text;
        selectionRect = getSelectionRect() || centeredRect();
        showTranslation(text, selectionRect);
      }
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") {
      return;
    }
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (changes[key]) {
        settings[key] = changes[key].newValue;
      }
    }
    if (!settings.enabled) {
      closeAll();
    }
  });

  async function getSettings() {
    const response = await sendMessage({ type: "GET_SETTINGS" });
    if (response?.ok) {
      settings = { ...DEFAULT_SETTINGS, ...response.settings };
    }
  }

  function handleSelectionEnd(event) {
    if (host.contains(event.target) || isEditable(event.target)) {
      return;
    }
    setTimeout(updateSelectionLauncher, 0);
  }

  function handleKeyboardSelection(event) {
    if (event.key === "Shift" || event.shiftKey) {
      updateSelectionLauncher();
    }
  }

  function updateSelectionLauncher() {
    if (!settings.enabled) {
      closeAll();
      return;
    }

    const text = normalizeText(window.getSelection()?.toString());
    const rect = getSelectionRect();
    if (!text || !rect || !containsEnglish(text)) {
      hideLauncher();
      return;
    }

    selectedText = text;
    selectionRect = rect;
    positionLauncher(rect);
    launcher.classList.add("visible");
  }

  async function showTranslation(text, rect) {
    hideLauncher();
    selectedText = normalizeText(text);
    selectionRect = rect || centeredRect();
    const currentRequest = ++requestId;
    retryWhenOnline = false;

    cardBody.innerHTML = `
      <p class="source-text"></p>
      <div class="loading-row"><span class="spinner"></span>正在翻译…</div>
    `;
    cardBody.querySelector(".source-text").textContent = selectedText;
    card.classList.add("visible");
    positionCard(selectionRect);

    if (selectedText.length > MAX_TEXT_LENGTH) {
      showError(`一次最多翻译 ${MAX_TEXT_LENGTH} 个字符。`);
      return;
    }

    const isWord = /^[a-z]+(?:['-][a-z]+)*$/i.test(selectedText);
    const [translationResponse, dictionaryResponse] = await Promise.all([
      sendMessage({ type: "TRANSLATE_TEXT", text: selectedText }),
      isWord
        ? sendMessage({ type: "LOOKUP_WORD", word: selectedText })
        : Promise.resolve(null)
    ]);

    if (currentRequest !== requestId) {
      return;
    }
    if (!translationResponse?.ok) {
      retryWhenOnline = !navigator.onLine || isNetworkError(translationResponse?.error);
      showError(translationResponse?.error || "翻译失败，请稍后重试。", true);
      return;
    }

    renderResult(
      selectedText,
      translationResponse.translation,
      dictionaryResponse?.ok ? dictionaryResponse.phonetic : ""
    );
    positionCard(selectionRect);
  }

  function renderResult(source, translation, phonetic) {
    cardBody.innerHTML = `
      <div class="source-row">
        <div>
          <p class="source-text"></p>
          <p class="phonetic"></p>
        </div>
        <button class="speak-button" type="button" aria-label="朗读英文">▶ 发音</button>
      </div>
      <div class="divider"></div>
      <p class="translation-label">中文翻译</p>
      <p class="translation-text"></p>
      <div class="result-actions">
        <button class="copy-button" type="button">复制译文</button>
      </div>
    `;
    cardBody.querySelector(".source-text").textContent = source;
    const phoneticElement = cardBody.querySelector(".phonetic");
    phoneticElement.textContent = phonetic || "";
    phoneticElement.hidden = !phonetic;
    cardBody.querySelector(".translation-text").textContent = translation;
    cardBody.querySelector(".speak-button").addEventListener("click", (event) => {
      speak(source, event.currentTarget);
    });
    cardBody.querySelector(".copy-button").addEventListener("click", copyTranslation);
  }

  function showError(message, canRetry = false) {
    cardBody.innerHTML = `
      <p class="source-text"></p>
      <div class="error-box">
        <strong>暂时无法翻译</strong>
        <p class="error-message"></p>
      </div>
      <div class="result-actions"></div>
    `;
    cardBody.querySelector(".source-text").textContent = selectedText;
    cardBody.querySelector(".error-message").textContent = message;
    if (canRetry) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.textContent = "重新尝试";
      retry.addEventListener("click", () => showTranslation(selectedText, selectionRect));
      cardBody.querySelector(".result-actions").append(retry);
    }
    positionCard(selectionRect);
  }

  function speak(text, button) {
    if (!("speechSynthesis" in window)) {
      showError("当前浏览器不支持英文朗读。");
      return;
    }

    if (activeSpeakButton === button && window.speechSynthesis.speaking) {
      window.speechSynthesis.cancel();
      resetSpeakButton(button);
      return;
    }

    resetSpeakButton(activeSpeakButton);
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = settings.voiceLocale;
    utterance.rate = Number(settings.speechRate) || 1;
    const voices = window.speechSynthesis.getVoices();
    utterance.voice =
      voices.find((voice) => voice.localService && voice.lang === settings.voiceLocale) ||
      voices.find((voice) => voice.lang === settings.voiceLocale) ||
      voices.find((voice) => voice.localService && voice.lang?.startsWith("en")) ||
      voices.find((voice) => voice.lang?.startsWith("en")) ||
      null;

    utterance.onstart = () => setSpeakButtonPlaying(button);
    utterance.onend = () => resetSpeakButton(button);
    utterance.onerror = () => resetSpeakButton(button);
    window.speechSynthesis.speak(utterance);
  }

  function setSpeakButtonPlaying(button) {
    activeSpeakButton = button;
    button.classList.add("playing");
    button.textContent = "■ 正在播放";
    button.setAttribute("aria-label", "停止朗读");
  }

  function resetSpeakButton(button) {
    if (!button) {
      return;
    }
    button.classList.remove("playing");
    button.textContent = "▶ 发音";
    button.setAttribute("aria-label", "朗读英文");
    if (activeSpeakButton === button) {
      activeSpeakButton = null;
    }
  }

  function handleOnline() {
    if (retryWhenOnline && card.classList.contains("visible") && selectedText) {
      retryWhenOnline = false;
      showTranslation(selectedText, selectionRect);
    }
  }

  async function copyTranslation(event) {
    const button = event.currentTarget;
    const translation = cardBody.querySelector(".translation-text")?.textContent || "";
    try {
      await navigator.clipboard.writeText(translation);
      button.textContent = "已复制";
      setTimeout(() => {
        button.textContent = "复制译文";
      }, 1200);
    } catch {
      button.textContent = "复制失败";
    }
  }

  function positionLauncher(rect) {
    const left = clamp(rect.right + 8, 8, window.innerWidth - 48);
    const top = clamp(rect.top - 4, 8, window.innerHeight - 48);
    launcher.style.left = `${left}px`;
    launcher.style.top = `${top}px`;
  }

  function positionCard(rect) {
    requestAnimationFrame(() => {
      const margin = 12;
      const width = card.offsetWidth || 340;
      const height = card.offsetHeight || 220;
      let left = clamp(rect.left, margin, window.innerWidth - width - margin);
      let top = rect.bottom + 12;
      if (top + height > window.innerHeight - margin) {
        top = rect.top - height - 12;
      }
      top = clamp(top, margin, window.innerHeight - height - margin);
      card.style.left = `${left}px`;
      card.style.top = `${top}px`;
    });
  }

  function handleOutsideClick(event) {
    if (!host.contains(event.target)) {
      closeAll();
    }
  }

  function handleKeydown(event) {
    if (event.key === "Escape") {
      closeAll();
    }
  }

  function closeAll() {
    requestId += 1;
    hideLauncher();
    card.classList.remove("visible");
    window.speechSynthesis?.cancel();
    resetSpeakButton(activeSpeakButton);
    retryWhenOnline = false;
  }

  function hideLauncher() {
    launcher.classList.remove("visible");
  }

  function getSelectionRect() {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
      return null;
    }
    const rect = selection.getRangeAt(0).getBoundingClientRect();
    return rect.width || rect.height ? rect : null;
  }

  function centeredRect() {
    const x = window.innerWidth / 2;
    const y = window.innerHeight / 2;
    return { left: x, right: x, top: y, bottom: y, width: 0, height: 0 };
  }

  function isEditable(target) {
    if (!(target instanceof Element)) {
      return false;
    }
    return Boolean(target.closest("input, textarea, select, [contenteditable='true']"));
  }

  function normalizeText(value) {
    return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  }

  function containsEnglish(text) {
    return /[a-z]/i.test(text);
  }

  function isNetworkError(message) {
    return /网络|超时|连接|断开|不可用/.test(message || "");
  }

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), Math.max(min, max));
  }

  async function sendMessage(message) {
    try {
      return await chrome.runtime.sendMessage(message);
    } catch {
      return { ok: false, error: "插件连接已断开，请刷新当前网页后重试。" };
    }
  }
})();
