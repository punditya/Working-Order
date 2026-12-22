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
