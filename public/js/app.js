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
  }
  document.querySelectorAll('[data-theme-set]').forEach(function (b) {
    b.addEventListener('click', function () { setTheme(b.getAttribute('data-theme-set')); });
  });
  document.querySelectorAll('[data-theme-toggle]').forEach(function (b) {
    b.addEventListener('click', function () { setTheme(root.classList.contains('dark') ? 'light' : 'dark'); });
  });
  syncTheme();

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

  // ---- Konfirmasi
  document.querySelectorAll('[data-confirm]').forEach(function (el) {
    el.addEventListener('click', function (e) {
      if (!window.confirm(el.getAttribute('data-confirm'))) e.preventDefault();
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
        alert('Maksimal ' + max + ' gambar');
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
