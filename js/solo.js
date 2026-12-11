// All-in-one page: show/hide the settings sheet and the camera preview.
// Tracking comes from controller.js, the character from stage.js (both on this page).
const $ = (id) => document.getElementById(id);
const sheet = $('sheet');
let hideTimer = 0;
function openSheet() { sheet.classList.remove('hide'); clearTimeout(hideTimer); }
function closeSheet() { sheet.classList.add('hide'); }
$('gear').onclick = () => (sheet.classList.contains('hide') ? openSheet() : closeSheet());
$('close').onclick = closeSheet;
// picking a picture closes the sheet after a moment, so the TV shows only Dai
$('grid').addEventListener('click', () => { clearTimeout(hideTimer); hideTimer = setTimeout(closeSheet, 900); });
$('showcam').onchange = (e) => { $('camthumb').classList.toggle('hide', !e.target.checked); };
$('camthumb').onclick = () => { $('showcam').checked = false; $('camthumb').classList.add('hide'); };
// once the camera runs, hide the start screen and go full screen if allowed
$('start').addEventListener('click', () => {
  const el = document.documentElement;
  try { (el.requestFullscreen || el.webkitRequestFullscreen || (() => {})).call(el); } catch (e) {}
  const check = setInterval(() => {
    if ($('start').classList.contains('hide')) { $('startwrap').classList.add('hide'); clearInterval(check); openSheet(); }
  }, 300);
});
