'use strict';
document.addEventListener('DOMContentLoaded', function () {
  // Mobile menu
  document.querySelectorAll('[data-toggle="nav"]').forEach(function (b) {
    b.addEventListener('click', function () { document.getElementById('nav').classList.toggle('open'); });
  });

  // Confirm dialogs
  document.querySelectorAll('[data-confirm]').forEach(function (el) {
    el.addEventListener('click', function (e) {
      if (!window.confirm(el.getAttribute('data-confirm'))) e.preventDefault();
    });
  });

  // Prevent double submit
  document.querySelectorAll('form').forEach(function (f) {
    f.addEventListener('submit', function () {
      setTimeout(function () { f.querySelectorAll('button').forEach(function (b) { b.disabled = true; }); }, 0);
    });
  });

  // Image previews + max file count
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
