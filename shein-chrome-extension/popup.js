const serverInput = document.getElementById('serverUrl');
const tokenInput = document.getElementById('pairingToken');
const statusEl = document.getElementById('status');
const saveBtn = document.getElementById('saveBtn');

chrome.storage.local.get(['serverUrl', 'pairingToken'], (res) => {
  serverInput.value = res.serverUrl || 'http://127.0.0.1:3456';
  tokenInput.value = res.pairingToken || '';
});

saveBtn.addEventListener('click', () => {
  const serverUrl = (serverInput.value || 'http://127.0.0.1:3456').trim().replace(/\/+$/, '');
  const pairingToken = (tokenInput.value || '').trim();
  chrome.storage.local.set({ serverUrl, pairingToken }, () => {
    statusEl.textContent = 'تم حفظ رابط البرنامج ورمز الاقتران بنجاح ✓';
    setTimeout(() => {
      statusEl.textContent = '';
    }, 2500);
  });
});
