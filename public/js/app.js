'use strict';
document.addEventListener('DOMContentLoaded', function () {
  var root = document.documentElement;

  // ---- Tema Light / Dark (disimpan di browser, seperti L&B)
  function syncTheme() {
    var dark = root.classList.contains('dark');
    document.querySelectorAll('[data-theme-set]').forEach(function (b) {
      b.setAttribute('aria-checked', String((b.getAttribute('data-theme-set') === 'dark') === dark));
    });
  }
  function setTheme(t) {
    root.classList.toggle('dark', t === 'dark');
    try { localStorage.setItem('wo-theme', t); } catch (e) { /* ignore */ }
    syncTheme();
  }
  document.querySelectorAll('[data-theme-set]').forEach(function (b) {
    b.addEventListener('click', function () { setTheme(b.getAttribute('data-theme-set')); });
  });
  document.querySelectorAll('[data-theme-toggle]').forEach(function (b) {
    b.addEventListener('click', function () { setTheme(root.classList.contains('dark') ? 'light' : 'dark'); });
  });
  syncTheme();

  // ---- Pop-up logout (halaman login): tombol tutup, dan hapus ?logout=1 dari URL
  var toast = document.querySelector('[data-logout-toast]');
  if (toast) {
    var close = toast.querySelector('[data-toast-close]');
    if (close) close.addEventListener('click', function () { toast.classList.add('hide'); });
    try {
      var u = new URL(window.location.href);
      u.searchParams.delete('logout');
      window.history.replaceState(null, '', u.pathname + u.search);
    } catch (e) { /* ignore */ }
  }

  // ---- "Update baru tersedia": setelah web di-deploy ulang, tawarkan muat ulang (sama dengan web Alana lain).
  (function () {
    var loaded = null, shown = null, dismissed = null;
    function show(v) {
      if (shown === v || dismissed === v) return;
      shown = v;
      var old = document.querySelector('.update-notice');
      if (old) old.remove();
      var el = document.createElement('div');
      el.className = 'update-notice';
      el.setAttribute('role', 'status');
      el.setAttribute('data-testid', 'update-notice');
      el.innerHTML = '<span class="update-dot" aria-hidden="true"></span><span>Update baru tersedia</span>' +
        '<button type="button" class="update-go">Update</button>' +
        '<button type="button" class="update-x" aria-label="Tutup">×</button>';
      el.querySelector('.update-go').addEventListener('click', function () { window.location.reload(); });
      el.querySelector('.update-x').addEventListener('click', function () { dismissed = v; el.remove(); });
      document.body.appendChild(el);
    }
    function check() {
      fetch('/api/version', { cache: 'no-store', credentials: 'same-origin' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (b) {
          var v = b && typeof b.version === 'string' ? b.version : null;
          if (!v) return;
          if (!loaded) loaded = v; else if (v !== loaded) show(v);
        })
        .catch(function () { /* offline: coba lagi nanti */ });
    }
    check();
    setInterval(check, 60000);
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') check(); });
  })();

  // ---- Logout otomatis bila tidak ada aktivitas di semua tab, dengan peringatan 1 menit sebelumnya.
  // Sesi di server ikut habis bila browser ditutup (setiap permintaan memperpanjangnya).
  (function () {
    var minutes = Number(document.body.getAttribute('data-idle-minutes'));
    if (!minutes) return; // belum login
    var KEY = 'wo-last-activity';
    var limit = minutes * 60000, warn = Math.min(60000, limit / 3);
    var mine = 0, lastPing = Date.now(), mouse = '', done = false, dlg = null;
    function last() {
      var shared = 0;
      try { shared = Number(localStorage.getItem(KEY)) || 0; } catch (e) { /* ignore */ }
      return shared <= Date.now() ? Math.max(mine, shared) : mine;
    }
    function mark() { mine = Date.now(); try { localStorage.setItem(KEY, String(mine)); } catch (e) { /* ignore */ } }
    function warning(sec) {
      if (sec === null) { if (dlg && dlg.open) dlg.close(); return; }
      if (!dlg) {
        dlg = document.createElement('dialog');
        dlg.className = 'idle-dlg';
        dlg.setAttribute('role', 'alertdialog');
        dlg.setAttribute('aria-labelledby', 'idle-title');
        dlg.setAttribute('aria-describedby', 'idle-text');
        dlg.innerHTML = '<h2 id="idle-title">Masih di sini?</h2>' +
          '<p id="idle-text">Tidak ada aktivitas. Demi keamanan, Anda akan keluar otomatis dalam <b></b>.</p>' +
          '<button type="button" class="btn">Tetap masuk</button>';
        dlg.querySelector('button').addEventListener('click', stay);
        dlg.addEventListener('cancel', function (e) { e.preventDefault(); stay(); });
        document.body.appendChild(dlg);
      }
      dlg.querySelector('b').textContent = sec + ' detik';
      if (!dlg.open) dlg.showModal();
    }
    function leave() {
      done = true;
      var go = function () { window.location.replace('/login?reason=idle'); };
      fetch('/logout', { method: 'POST', headers: { 'X-CSRF-Token': document.body.getAttribute('data-csrf') }, redirect: 'manual', credentials: 'same-origin' }).then(go, go);
    }
    function check() {
      if (done) return;
      var idle = Date.now() - last();
      if (idle >= limit) return leave();
      warning(idle >= limit - warn ? Math.ceil((limit - idle) / 1000) : null);
      // Dipakai tanpa pindah halaman (mis. mengetik lama): perpanjang sesi di server.
      if (last() > lastPing && Date.now() - lastPing >= Math.min(60000, limit / 4)) {
        lastPing = Date.now();
        fetch('/api/version', { cache: 'no-store', credentials: 'same-origin' }).catch(function () { /* offline: dicoba lagi */ });
      }
    }
    function stay() { if (Date.now() - last() < limit) mark(); check(); }
    function activity(e) {
      // Peringatan terbuka: hanya tombolnya yang berlaku, agar klik tidak mengenai isi halaman di baliknya.
      if (done || (dlg && dlg.open)) return;
      if (e.type === 'pointermove') {
        // Browser bisa mengirim gerakan palsu saat isi halaman berubah di bawah kursor yang diam.
        var at = e.screenX + ',' + e.screenY;
        if (at === mouse) return;
        mouse = at;
      }
      if (Date.now() - last() >= limit) return check(); // baru bangun dari sleep: jangan dianggap aktif lagi
      if (Date.now() - mine < 1000) return;
      mark();
      check();
    }
    mark();
    ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'].forEach(function (t) { window.addEventListener(t, activity, { capture: true, passive: true }); });
    document.addEventListener('visibilitychange', check);
    window.addEventListener('pageshow', check);
    setInterval(check, 1000);
  })();

  // ---- Dialog Export: filter tanggal, hotel, departemen, area + format PDF/Excel
  document.querySelectorAll('[data-export-open]').forEach(function (btn) {
    var dlg = btn.parentNode.querySelector('[data-export-dialog]');
    if (!dlg) return;
    var form = dlg.querySelector('[data-export-form]');
    var err = dlg.querySelector('[data-export-error]');
    var last = null;
    function close() { dlg.hidden = true; document.body.style.overflow = ''; if (last) last.focus(); }
    btn.addEventListener('click', function () {
      last = document.activeElement;
      err.hidden = true;
      dlg.hidden = false;
      document.body.style.overflow = 'hidden';
      var first = form.querySelector('input:not([type=hidden]),select');
      if (first) first.focus();
    });
    dlg.querySelectorAll('[data-export-close]').forEach(function (c) { c.addEventListener('click', close); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !dlg.hidden) close(); });
    form.addEventListener('submit', function (e) {
      var from = form.elements.from.value, to = form.elements.to.value;
      if (from && to && from > to) {
        e.preventDefault();
        err.textContent = 'Tanggal "dari" harus sebelum atau sama dengan "sampai".';
        err.hidden = false;
        return;
      }
      // File diunduh; halaman tetap. Tutup dialog sesaat setelah unduhan dimulai.
      setTimeout(close, 300);
    });
  });

  // ---- Menu akun (pojok kanan atas, seperti L&B): My Account / Clear Site Data / Logout
  var menus = document.querySelectorAll('[data-user-menu]');
  function closeMenus(except) {
    menus.forEach(function (m) {
      if (m === except) return;
      var pop = m.querySelector('[role="menu"]');
      if (pop && !pop.hidden) { pop.hidden = true; m.querySelector('[data-um-toggle]').setAttribute('aria-expanded', 'false'); }
    });
  }
  menus.forEach(function (m) {
    var btn = m.querySelector('[data-um-toggle]');
    var pop = m.querySelector('[role="menu"]');
    btn.addEventListener('click', function () {
      var open = pop.hidden;
      closeMenus(m);
      pop.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
    });
  });
  document.addEventListener('mousedown', function (e) {
    if (e.target.closest && (e.target.closest('[data-user-menu]') || e.target.closest('.wo-dialog'))) return;
    closeMenus(null);
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeMenus(null); });
  // Clear Site Data: cache, service worker, storage browser untuk situs ini (tema & sesi login tetap).
  document.querySelectorAll('[data-clear-site]').forEach(function (b) {
    b.addEventListener('click', function () {
      var label = b.querySelector('[data-clear-label]');
      b.disabled = true;
      label.textContent = 'Membersihkan…';
      var keep = null;
      try { keep = localStorage.getItem('wo-theme'); } catch (e) { /* ignore */ }
      var csrf = (document.querySelector('input[name="_csrf"]') || {}).value || '';
      var jobs = [fetch('/clear-site-data', { method: 'POST', headers: { 'X-CSRF-Token': csrf }, cache: 'no-store', credentials: 'same-origin' })];
      if (window.caches) jobs.push(caches.keys().then(function (k) { return Promise.all(k.map(function (x) { return caches.delete(x); })); }));
      if (navigator.serviceWorker) jobs.push(navigator.serviceWorker.getRegistrations().then(function (r) { return Promise.all(r.map(function (x) { return x.unregister(); })); }));
      Promise.all(jobs.map(function (p) { return p.catch(function () {}); })).then(function () {
        try { localStorage.clear(); sessionStorage.clear(); if (keep) localStorage.setItem('wo-theme', keep); } catch (e) { /* ignore */ }
        label.textContent = 'Data situs dibersihkan';
        setTimeout(function () { window.location.reload(); }, 1000);
      });
    });
  });
  // Foto profil dari Accounts gagal dimuat → inisial.
  document.querySelectorAll('img[data-avatar-img]').forEach(function (img) {
    function fallback() {
      var s = document.createElement('span');
      s.className = img.className;
      s.setAttribute('aria-hidden', 'true');
      s.textContent = img.getAttribute('data-initials') || '?';
      img.replaceWith(s);
    }
    if (img.complete && img.naturalWidth === 0) fallback(); else img.addEventListener('error', fallback);
  });

  // ---- Drawer navigasi (mobile / tablet)
  var sidebar = document.getElementById('sidebar');
  var backdrop = document.querySelector('.backdrop');
  function nav(open) {
    if (!sidebar) return;
    sidebar.classList.toggle('open', open);
    if (backdrop) backdrop.classList.toggle('hidden', !open);
    document.body.style.overflow = open ? 'hidden' : '';
  }
  document.querySelectorAll('[data-nav-open]').forEach(function (b) { b.addEventListener('click', function () { nav(true); }); });
  document.querySelectorAll('[data-nav-close]').forEach(function (b) { b.addEventListener('click', function () { nav(false); }); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') nav(false); });

  // ---- Dialog milik web (pengganti confirm/alert bawaan browser)
  // opts: { title, text, ok, cancel, tone: 'danger'|'ok'|'brand', alert: true }. Hasil: Promise<boolean>.
  function dialog(opts) {
    return new Promise(function (resolve) {
      var prev = document.activeElement;
      var wrap = document.createElement('div');
      wrap.className = 'wo-dialog';
      wrap.setAttribute('role', 'alertdialog');
      wrap.setAttribute('aria-modal', 'true');
      wrap.innerHTML =
        '<div class="wo-dialog-backdrop" data-dialog-cancel></div>' +
        '<div class="wo-dialog-panel" role="document">' +
        '<div class="wo-dialog-head"><span class="wo-dialog-icon ' + (opts.tone || 'danger') + '" aria-hidden="true">!</span>' +
        '<div><h2 class="wo-dialog-title"></h2><p class="wo-dialog-text"></p></div></div>' +
        '<div class="wo-dialog-actions">' +
        (opts.alert ? '' : '<button type="button" class="btn secondary" data-dialog-cancel></button>') +
        '<button type="button" class="btn" data-dialog-ok></button></div></div>';
      wrap.querySelector('.wo-dialog-title').textContent = opts.title;
      var text = wrap.querySelector('.wo-dialog-text');
      if (opts.text) text.textContent = opts.text; else text.remove();
      var okBtn = wrap.querySelector('[data-dialog-ok]');
      okBtn.textContent = opts.ok || (opts.alert ? 'OK' : 'Ya, lanjutkan');
      okBtn.classList.add(opts.alert ? 'brand' : (opts.tone || 'danger'));
      var cancelBtn = wrap.querySelector('button[data-dialog-cancel]');
      if (cancelBtn) cancelBtn.textContent = opts.cancel || 'Batal';
      var title = wrap.querySelector('.wo-dialog-title');
      title.id = 'wo-dialog-' + Date.now();
      wrap.setAttribute('aria-labelledby', title.id);
      function done(ok) {
        document.removeEventListener('keydown', onKey, true);
        wrap.remove();
        document.body.style.overflow = '';
        if (prev && prev.focus) prev.focus();
        resolve(ok);
      }
      function onKey(e) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(!!opts.alert); }
        if (e.key === 'Tab') {
          var items = wrap.querySelectorAll('button');
          var first = items[0], last = items[items.length - 1];
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        }
      }
      wrap.querySelectorAll('[data-dialog-cancel]').forEach(function (b) { b.addEventListener('click', function () { done(!!opts.alert); }); });
      okBtn.addEventListener('click', function () { done(true); });
      document.addEventListener('keydown', onKey, true);
      document.body.appendChild(wrap);
      document.body.style.overflow = 'hidden';
      (cancelBtn || okBtn).focus();
    });
  }

  // ---- Konfirmasi: <button data-confirm="Tolak work order ini?"> (opsional data-confirm-text)
  document.querySelectorAll('[data-confirm]').forEach(function (el) {
    el.addEventListener('click', function (e) {
      if (el.getAttribute('data-confirmed') === '1') { el.removeAttribute('data-confirmed'); return; }
      e.preventDefault();
      var tone = el.classList.contains('ok') ? 'ok' : (el.classList.contains('secondary') ? 'brand' : 'danger');
      dialog({
        title: el.getAttribute('data-confirm'),
        text: el.getAttribute('data-confirm-text'),
        ok: (el.getAttribute('data-confirm-ok') || el.textContent).trim(),
        tone: tone
      }).then(function (ok) {
        if (!ok) return;
        if (el.form && el.form.requestSubmit) { el.form.requestSubmit(el); return; }
        el.setAttribute('data-confirmed', '1');
        el.click();
      });
    });
  });

  // ---- Cegah kirim ganda
  document.querySelectorAll('form[method=post]').forEach(function (f) {
    f.addEventListener('submit', function () {
      setTimeout(function () { f.querySelectorAll('button').forEach(function (b) { b.disabled = true; }); }, 0);
    });
  });

  // ---- Pratinjau foto + batas jumlah
  document.querySelectorAll('input[type=file][data-preview]').forEach(function (input) {
    input.addEventListener('change', function () {
      var box = document.getElementById(input.getAttribute('data-preview'));
      var max = Number(input.getAttribute('data-max') || 6);
      box.innerHTML = '';
      if (input.files.length > max) {
        dialog({ title: 'Maksimal ' + max + ' gambar', text: 'Pilih ulang paling banyak ' + max + ' gambar.', alert: true, tone: 'brand' });
        input.value = '';
        return;
      }
      Array.prototype.forEach.call(input.files, function (file) {
        var img = document.createElement('img');
        img.src = URL.createObjectURL(file);
        img.alt = file.name;
        box.appendChild(img);
      });
    });
  });
});
