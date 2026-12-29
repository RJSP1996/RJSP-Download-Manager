document.getElementById('send').addEventListener('click', () => {
  const input = document.getElementById('url');
  const status = document.getElementById('status');
  const url = input.value.trim();
  if (!url) {
    status.textContent = 'Enter a link first.';
    return;
  }
  chrome.runtime.sendNativeMessage('com.vektor.downloadmanager', { url }, (res) => {
    if (chrome.runtime.lastError || !res?.ok) {
      status.textContent = res?.error || 'Native host not registered yet.';
    } else {
      status.textContent = 'Sent to Vektor.';
      input.value = '';
    }
  });
});
