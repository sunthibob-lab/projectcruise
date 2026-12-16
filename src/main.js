import { Game } from './core/Game.js';

const ui = document.getElementById('ui');
const errorEl = document.getElementById('error');

function showError(err) {
  console.error(err);
  errorEl.textContent = `Something went wrong:\n\n${err?.stack || err}`;
  errorEl.classList.add('show');
}
window.addEventListener('error', (e) => showError(e.error || e.message));
window.addEventListener('unhandledrejection', (e) => showError(e.reason));

const game = new Game(document.getElementById('game'), ui);
window.__cruise = game; // handy for debugging from the console

game
  .init()
  .then(() => {
    const btn = document.getElementById('btn-start');
    const garageBtn = document.getElementById('btn-start-garage');
    document.getElementById('loading').textContent = '';
    btn.disabled = garageBtn.disabled = false;
    btn.focus();
    const go = () => {
      if (game.started) return;
      document.getElementById('start').classList.remove('show');
      game.start();
    };
    game.onStartRequested = go;
    btn.addEventListener('click', go);
    garageBtn.addEventListener('click', () => game.garage.open('start'));
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Enter' && !game.started && !game.garage.isOpen) go();
    });
  })
  .catch(showError);
