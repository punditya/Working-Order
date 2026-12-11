/* Tema dipasang sebelum halaman tampil (tanpa kedip terang -> gelap), seperti L&B. */
try {
  var t = localStorage.getItem('wo-theme');
  if (t !== 'dark' && t !== 'light') t = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.classList.toggle('dark', t === 'dark');
} catch (e) { /* ignore */ }
