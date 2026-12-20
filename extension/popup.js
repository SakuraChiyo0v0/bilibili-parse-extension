const DEFAULTS = { singleClickMode: 'mp4', preferCodec: 'auto', showToast: true };
const ids = Object.keys(DEFAULTS);

function load() {
  chrome.storage.local.get(DEFAULTS, (v) => {
    for (const id of ids) {
      const node = document.getElementById(id);
      if (node.type === 'checkbox') node.checked = !!v[id];
      else node.value = v[id];
    }
  });
}

function save() {
  const next = {};
  for (const id of ids) {
    const node = document.getElementById(id);
    next[id] = node.type === 'checkbox' ? node.checked : node.value;
  }
  chrome.storage.local.set(next, () => {
    const saved = document.getElementById('saved');
    saved.textContent = '已保存';
    setTimeout(() => (saved.textContent = ''), 1200);
  });
}

document.addEventListener('DOMContentLoaded', () => {
  load();
  for (const id of ids) document.getElementById(id).addEventListener('change', save);
});
