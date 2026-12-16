/** Pause menu, settings panel and help overlay. */
export class Menu {
  /** Show the car's condition on the pause menu's repair button. */
  updateRepair(overall) {
    const pct = Math.round(overall * 100);
    this.repairBtn.querySelector('.btn-sub').textContent = `· ${pct}%`;
    this.repairBtn.classList.toggle('damaged', pct < 100);
    this.repairBtn.disabled = pct >= 100;
  }

  constructor(root, settings, handlers) {
    this.root = root;
    this.settings = settings;
    this.handlers = handlers;
    this.pauseEl = root.querySelector('#pause');
    this.settingsEl = root.querySelector('#settings');
    this.helpEl = root.querySelector('#help');
    this.open = false;

    root.querySelector('#btn-resume').onclick = () => this.close();
    root.querySelector('#btn-settings').onclick = () => this.showSettings(true);
    root.querySelector('#btn-reset').onclick = () => {
      handlers.onReset();
      this.close();
    };
    root.querySelector('#btn-help').onclick = () => this.toggleHelp(true);
    this.repairBtn = root.querySelector('#btn-repair');
    this.repairBtn.onclick = () => {
      handlers.onRepair();
      this.updateRepair(1);
    };
    root.querySelector('#btn-garage').onclick = () => {
      // Stay paused; the garage takes over the screen.
      this.pauseEl.classList.remove('show');
      handlers.onGarage();
    };
    root.querySelector('#btn-settings-back').onclick = () => this.showSettings(false);
    root.querySelector('#btn-help-close').onclick = () => this.toggleHelp(false);

    // Keep controls in sync when a setting changes elsewhere (e.g. F3).
    settings.onChange((key, val) => {
      if (!key) return;
      const input = this.settingsEl.querySelector(`[data-setting="${key}"]`);
      if (!input) return;
      if (input.type === 'checkbox') input.checked = !!val;
      else if (input.value !== String(val)) input.value = val;
    });
    // Bind settings controls by data attribute.
    for (const input of this.settingsEl.querySelectorAll('[data-setting]')) {
      const key = input.dataset.setting;
      const v = settings.get(key);
      if (input.type === 'checkbox') input.checked = !!v;
      else input.value = v;
      const out = input.parentElement.querySelector('output');
      if (out) out.textContent = input.value;
      input.addEventListener('input', () => {
        let val = input.type === 'checkbox' ? input.checked : input.value;
        if (input.type === 'range') val = parseFloat(val);
        if (out) out.textContent = input.value;
        settings.set(key, val);
      });
    }
  }

  toggle() {
    if (this.open) this.close();
    else this.show();
  }

  /** Back from the garage to the pause menu. */
  reshow() {
    this.pauseEl.classList.add('show');
    this.showSettings(false);
  }

  show() {
    this.open = true;
    this.pauseEl.classList.add('show');
    this.showSettings(false);
    this.handlers.onPause(true);
  }

  close() {
    this.open = false;
    this.pauseEl.classList.remove('show');
    this.settingsEl.classList.remove('show');
    this.handlers.onPause(false);
  }

  /** Esc while a sub panel is open goes back one level. */
  back() {
    if (this.settingsEl.classList.contains('show')) this.showSettings(false);
    else this.toggle();
  }

  showSettings(on) {
    this.settingsEl.classList.toggle('show', on);
    this.pauseEl.querySelector('.panel').classList.toggle('hidden', on);
  }

  toggleHelp(force) {
    const on = force ?? !this.helpEl.classList.contains('show');
    this.helpEl.classList.toggle('show', on);
  }
}
