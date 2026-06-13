const DEFAULT_SETTINGS = {
  enabled: true,
  voiceLocale: "en-US",
  speechRate: 1
};

const enabled = document.querySelector("#enabled");
const voiceLocale = document.querySelector("#voiceLocale");
const speechRate = document.querySelector("#speechRate");
const status = document.querySelector("#status");
let statusTimer;

initialize();

enabled.addEventListener("change", saveSettings);
voiceLocale.addEventListener("change", saveSettings);
speechRate.addEventListener("change", saveSettings);

async function initialize() {
  const response = await chrome.runtime.sendMessage({ type: "GET_SETTINGS" });
  const settings = response?.ok ? response.settings : DEFAULT_SETTINGS;
  enabled.checked = settings.enabled;
  voiceLocale.value = settings.voiceLocale;
  speechRate.value = String(settings.speechRate);
}

async function saveSettings() {
  const response = await chrome.runtime.sendMessage({
    type: "UPDATE_SETTINGS",
    settings: {
      enabled: enabled.checked,
      voiceLocale: voiceLocale.value,
      speechRate: Number(speechRate.value)
    }
  });

  showStatus(response?.ok ? "设置已保存" : "保存失败，请重试");
}

function showStatus(message) {
  clearTimeout(statusTimer);
  status.textContent = message;
  statusTimer = setTimeout(() => {
    status.textContent = "";
  }, 1600);
}
