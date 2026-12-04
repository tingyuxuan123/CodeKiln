// Pairs this extension with the desktop app: the token the user pastes is
// what lets CodeKiln tell this extension from anything else on the machine.
// Stored in chrome.storage.local; background.js reads it and connects.

const TOKEN_KEY = 'pairingToken';
const PAIRING_TOKEN = /^[0-9a-f]{64}$/;

const input = document.getElementById('token');
const status = document.getElementById('status');

function say(text, tone) {
  status.textContent = text;
  if (tone) status.dataset.tone = tone;
  else delete status.dataset.tone;
}

async function load() {
  const stored = await chrome.storage.local.get(TOKEN_KEY);
  const token = stored?.[TOKEN_KEY];
  if (typeof token === 'string' && token) {
    input.value = token;
    say('Paired. CodeKiln connects when it is running.', 'ok');
    return;
  }
  say('Not paired yet.');
}

input.addEventListener('input', () => say(''));

document.getElementById('save').addEventListener('click', async () => {
  const token = input.value.replace(/[\s-]+/g, '').toLowerCase();
  if (!PAIRING_TOKEN.test(token)) {
    say('That is not a pairing token: 64 hex characters, copied from CodeKiln.', 'error');
    return;
  }
  await chrome.storage.local.set({ [TOKEN_KEY]: token });
  input.value = token;
  say('Saved. CodeKiln connects within a minute.', 'ok');
  // background.js keeps its own alarm; nudge it so pairing takes effect now.
  chrome.alarms.create('connect', { when: Date.now() + 200 });
});

document.getElementById('clear').addEventListener('click', async () => {
  await chrome.storage.local.remove(TOKEN_KEY);
  input.value = '';
  say('Forgotten. CodeKiln can no longer reach this browser.');
});

void load();
