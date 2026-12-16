const status = document.getElementById('status');
const main = document.getElementById('main');

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  Object.assign(e, props);
  for (const k of kids) e.append(k);
  return e;
}

async function render() {
  const s = await window.syncwave.getState();
  status.className = 'card ' + (s.status === 'ready' ? 'ok' : s.status === 'error' ? 'bad' : '');
  status.replaceChildren(
    el('span', { className: 'dot' }),
    s.status === 'ready' ? 'Running' : s.status === 'error' ? s.error : 'Starting…',
  );
  main.replaceChildren();
  if (s.status !== 'ready') return;

  const host = el('div', { className: 'card' },
    el('b', { textContent: '1. Host (this computer)' }),
    el('p', { textContent: 'Opens in your browser. Use Chrome or Edge to share a tab’s audio.' }),
    el('button', { textContent: 'Open the host page', onclick: () => window.syncwave.openHost() }),
  );
  main.append(host);

  const join = el('div', { className: 'card' }, el('b', { textContent: '2. Phones on the same Wi-Fi' }));
  if (s.urls.length === 0) {
    join.append(el('p', { className: 'err', textContent: 'No Wi-Fi/LAN address found. Connect this computer to the same network as the phones.' }));
  }
  s.urls.forEach((u, i) => {
    join.append(
      el('p', { textContent: 'Scan, or type this address into the phone’s browser:' }),
      el('div', { className: 'row' },
        el('img', { src: s.qrs[i], alt: 'QR code for ' + u }),
        el('div', {}, el('div', { className: 'url', textContent: u }), el('button', { className: 'secondary', textContent: 'Copy', onclick: () => window.syncwave.copy(u) })),
      ),
    );
  });
  join.append(el('small', { textContent: 'If phones cannot connect, allow SyncWave through the firewall (ports 3000 and 4000).' }));
  main.append(join);
}

window.syncwave.onState(render);
render();
