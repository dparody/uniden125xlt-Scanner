import { BANKS, SLOTS, MODES, DELAYS, TONES, SETTINGS, SETTING_IDS, bankOf, slotsIn, channel, mhz, settingFields, validateSetting, emptyMemory, demoMemory, exportCsv, importCsv } from './memory.js';
import { Radio, RadioReplyError, decodeScreen } from './radio.js';
import { setupAudioRecording } from './audio.js';
import { datedFilename } from './filenames.js';

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
const has = (object, key) => Object.hasOwn(object, key);
const pad = n => String(n).padStart(3, '0');
const bankLabel = n => n % 10;
const storageKey = 'bandwork.memory.v1';
let memory = restore();
let bank = 1, view = 'channels';
let radio, polling, screen, reception, toastTimer, scannerBankFlags;
let connecting = false, controlling = false, transferring = false, cancelled = false;
let liveLevels = { VOL: 8, SQL: 2 };
let baud = 'auto', ticks = 0;
let demo = { mode: 'HOLD', slot: 1, digits: '', func: false, menu: -1, level: '' };
const connectionHint = 'In desktop Chrome or Edge, connect a powered scanner by USB and select its serial or COM port.';
const demoMenus = ['Program channel','Scan banks','Set priority','Set backlight','Set contrast'];

function restore() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved?.channels && saved?.banks && saved?.settings) return saved;
  } catch {}
  return demoMemory();
}

function persist() {
  try { localStorage.setItem(storageKey, JSON.stringify(memory)); }
  catch { toast('Browser storage is unavailable. Export a CSV to keep your edits.', true); }
}

function saveEdit() {
  if (memory.demo) memory.demoEdited = true;
  persist();
}

function toast(text, error = false) {
  const node = $('#notice');
  node.textContent = text;
  node.dataset.error = error;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.hidden = true; }, error ? 10000 : 4500);
}

const status = message => { $('#transfer-status').textContent = message; };
function options(choices, current) {
  return choices.map(([value, label]) => '<option value="' + esc(value) + '"' +
    (String(value) === String(current) ? ' selected' : '') + '>' + esc(label) + '</option>').join('');
}

let confirmAction;
function clearConfirmation() {
  $('#confirm').hidden = true;
  confirmAction = null;
}

function confirmInline(title, message, label, action) {
  $('#confirm-title').textContent = title;
  $('#confirm-text').textContent = message;
  $('#confirm-apply').textContent = label;
  confirmAction = action;
  const panel = $('#confirm');
  panel.hidden = false;
  $('#confirm-cancel').focus();
  panel.scrollIntoView({ block:'nearest' });
}

function setup(open = $('#setup').hidden) {
  $('#setup').hidden = !open;
  $('#help').setAttribute('aria-expanded', open);
}

function readDraft(number) {
  return memory.drafts?.[number];
}

function draftCount() {
  return Object.keys(memory.drafts ?? {}).length;
}

function renderGridMessage() {
  const count = draftCount();
  $('#channel-message').textContent = count
    ? count + ' unfinished ' + (count === 1 ? 'row needs' : 'rows need') + ' a valid frequency and channel name before exporting or writing.'
    : 'Edit any of the 50 slots. Use Clear to empty a programmed slot.';
}

function cellInput(number, field, label, value, attrs = '') {
  const id = 'ch' + number + '-' + field;
  return '<td><input id="' + id + '" aria-label="Channel ' + number + ' ' + label +
    '" data-field="' + field + '" value="' + esc(value) + '" ' + attrs + '></td>';
}

function cellSelect(number, field, label, value, choices) {
  return '<td><select aria-label="Channel ' + number + ' ' + label + '" data-field="' + field + '">' +
    options(choices,value) + '</select></td>';
}

function cellCheck(number, field, label, value) {
  return '<td class="flag-cell"><input aria-label="Channel ' + number + ' ' + label +
    '" data-field="' + field + '" type="checkbox"' + (Number(value) ? ' checked' : '') + '></td>';
}

function channelRow(number) {
  const entry = memory.channels[number];
  const draft = readDraft(number);
  const data = draft ?? (entry ? { ...entry, frequency:mhz(entry.units) } : {});
  const tones = [...TONES].map(([id,name]) => [id,id ? name : '—']);
  if (data.tone != null && !TONES.has(Number(data.tone))) tones.push([data.tone,'Code ' + data.tone]);
  const blank = entry || draft ? '' : ' class="blank-row"';
  return '<tr data-slot="' + number + '"' + blank + '><th scope="row" class="channel-number">' + pad(number) + '</th>' +
    cellInput(number,'name','name',data.name ?? '', 'maxlength="16" autocomplete="off"' +
      (draft?.invalidField === 'name' ? ' aria-invalid="true"' : '')) +
    cellInput(number,'frequency','frequency in MHz',data.frequency ?? '', 'inputmode="decimal" autocomplete="off"' +
      (draft && draft.invalidField !== 'name' ? ' aria-invalid="true"' : '')) +
    cellSelect(number,'mode','modulation',data.mode ?? 'AUTO',MODES.map(x => [x,x])) +
    cellSelect(number,'tone','tone',data.tone ?? '0',tones) +
    cellSelect(number,'delay','delay',data.delay ?? '2',DELAYS.map(n => [n,n + ' s'])) +
    cellCheck(number,'locked','locked out',data.locked) + cellCheck(number,'priority','priority',data.priority) +
    '<td><div class="row-actions"><button class="row-button" data-tune="' + number + '" aria-label="Tune channel ' + number +
    '"' + (!entry ? ' disabled' : '') + '>Tune</button><button class="row-button" data-clear="' + number + '" aria-label="Clear channel ' + number +
    '"' + (!entry && !draft ? ' disabled' : '') + '>Clear</button></div></td></tr>';
}

function renderCounts() {
  const slots = slotsIn(bank);
  $('#bank-title').textContent = 'Bank ' + bankLabel(bank);
  $('#bank-summary').textContent = slots.filter(n => memory.channels[n]).length + ' programmed · Channels ' + pad(slots[0]) + '–' + pad(slots.at(-1));
  $('#channel-total').textContent = Object.values(memory.channels).filter(Boolean).length;
  renderGridMessage();
}

function renderBanks() {
  const focusedBank = document.activeElement?.dataset?.bank;
  $('#banks').innerHTML = BANKS.map(n => {
    const name = memory.banks[n]?.name;
    const enabled = (radio ? scannerBankFlags?.[n-1] : undefined) ?? (memory.banks[n]?.enabled !== false);
    return '<button data-bank="' + n + '" aria-pressed="' + enabled + '" data-current="' + (bank === n) +
      '" aria-label="Bank ' + bankLabel(n) + (name ? ' · ' + esc(name) : '') + '" title="' +
      esc(name || 'Bank ' + bankLabel(n)) + (enabled ? ' · Scan enabled' : ' · Scan disabled') + '"><strong>' + bankLabel(n) +
      '</strong><span>' + esc(name || 'Unnamed') + '</span><span class="bank-scan" aria-hidden="true">' +
      (enabled ? 'ON' : 'OFF') + '</span></button>';
  }).join('');
  if (focusedBank) $('#banks').querySelector('[data-bank="' + focusedBank + '"]')?.focus({ preventScroll:true });
  $('#bank-name').value = memory.banks[bank]?.name ?? '';
}

function renderChannels(top = false) {
  $('#rows').innerHTML = slotsIn(bank).map(channelRow).join('');
  if (top) $('.table-wrap').scrollTop = 0;
  renderCounts();
}

function revealChannel(number) {
  bank = bankOf(number);
  view = 'channels';
  render();
  const input = $('#ch' + number + '-name');
  input.focus();
  input.closest('tr').scrollIntoView({ block:'nearest' });
}

function commitRow(row) {
  const number = Number(row.dataset.slot);
  const data = {};
  for (const node of row.querySelectorAll('[data-field]')) {
    data[node.dataset.field] = node.type === 'checkbox' ? Number(node.checked) : node.value;
    node.removeAttribute('aria-invalid');
    node.removeAttribute('title');
  }
  const frequency = row.querySelector('[data-field=frequency]');
  const name = row.querySelector('[data-field=name]');
  const current = memory.channels[number];
  const blank = !data.name.trim() && !data.frequency.trim() &&
    data.mode === 'AUTO' && data.tone === '0' && data.delay === '2' && !data.locked && !data.priority;
  memory.drafts ??= {};
  try {
    if (!current && blank) delete memory.drafts[number];
    else {
      memory.channels[number] = channel(number,data.name,data.frequency,data.mode,data.tone,data.delay,data.locked,data.priority);
      delete memory.drafts[number];
    }
  } catch (error) {
    const invalid = error.message.includes('ASCII') ? name : frequency;
    memory.drafts[number] = { ...data, invalidField:invalid.dataset.field };
    invalid.setAttribute('aria-invalid','true');
    invalid.title = error.message;
  }
  if (!draftCount()) delete memory.drafts;
  row.classList.toggle('blank-row', !memory.channels[number] && !readDraft(number));
  saveEdit();
  renderCounts();
  renderState();
}

function settingName(id) {
  return id.startsWith('CSP:') ? 'Search range ' + id.split(':')[1] : settingFields(id)[0][0];
}

function settingForm(id) {
  const values = memory.settings[id] ?? [];
  const fields = settingFields(id).map(([label,kind,max],index) => {
    const value = values[index] ?? '';
    let input;
    if (Array.isArray(kind)) input = '<select name="' + index + '" required>' + options([['','Choose…'],...kind],value) + '</select>';
    else if (kind === 'freq') input = '<input name="' + index + '" inputmode="decimal" required value="' + (value ? mhz(value) : '') + '">';
    else if (kind === 'bits') input = '<input name="' + index + '" inputmode="numeric" pattern="[01]{5,10}" maxlength="10" required value="' + esc(value) + '">';
    else input = '<input name="' + index + '" type="number" min="' + kind + '" max="' + max + '" required value="' + esc(value) + '">';
    return '<label class="field">' + esc(label) + input + '</label>';
  });
  return '<form class="setting-form" data-setting="' + id + '"><h3>' + esc(settingName(id)) + '</h3><div class="setting-inputs">' +
    fields.join('') + '</div><div class="file-actions"><button class="outline" type="submit">Apply</button>' +
    '<button class="quiet" type="button" data-unset' + (!values.length ? ' disabled' : '') +
    '>Clear</button></div><p class="form-error" role="status" hidden></p></form>';
}

function renderSettings() {
  const target = $('#settings-fields');
  const open = new Set([...target.querySelectorAll('details[open]')].map(node => node.dataset.group));
  const first = !target.children.length;
  const groups = new Map();
  for (const id of SETTING_IDS) {
    const name = SETTINGS[id]?.[0] ?? 'Custom search ranges';
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(id);
  }
  target.innerHTML = '<p class="settings-note subtle">Read your scanner to load the settings supported by its model.</p>' +
    [...groups].map(([name,ids]) => '<details data-group="' + esc(name) + '"' +
      (open.has(name) || first && name === 'Receiver' ? ' open' : '') + '><summary>' + esc(name) +
      '</summary><div class="settings-grid">' + ids.map(settingForm).join('') + '</div></details>').join('');
}

function revealSetting(id) {
  view = 'settings';
  render();
  const form = $('[data-setting="' + id + '"]');
  form.closest('details').open = true;
  form.querySelector('input, select').focus();
}

function renderState() {
  const live = Boolean(radio);
  $('#connection').dataset.mode = live ? 'live' : 'offline';
  $('#connection').lastChild.textContent = connecting ? ' Connecting…' : live ? ' USB connected' : ' Demo mode';
  $('#model').textContent = live ? radio.model + ' · ' + radio.baudRate + ' baud' : 'USB disconnected';
  $('#connect-label').textContent = live ? 'Disconnect USB' : 'Connect USB';
  $('#device-foot').lastChild.textContent = live ? ' Live USB controls and display' : ' Simulated display and keys';
  $('#connect').disabled = connecting || transferring || controlling;
  for (const selector of ['#bank-name','#import','#demo','#new-workspace']) $(selector).disabled = transferring;
  for (const button of $$('#banks button')) button.disabled = transferring || connecting || controlling;
  for (const node of $$('#rows input, #rows select, #settings-fields input, #settings-fields select, #settings-fields [type=submit]')) node.disabled = transferring;
  for (const node of $$('#rows [data-clear], #rows [data-tune]')) {
    const number = Number(node.closest('tr').dataset.slot);
    node.disabled = transferring || (node.dataset.tune ? !memory.channels[number] || controlling || connecting :
      !memory.channels[number] && !readDraft(number));
  }
  for (const key of $$('#radio-keys button')) key.disabled = transferring || connecting || controlling;
  $('#rotary').disabled = transferring || connecting;
  $('#read').disabled = !live || transferring || controlling;
  $('#write').disabled = !live || transferring || controlling || memory.demo || draftCount() > 0;
  $('#write').title = draftCount() ? 'Finish or clear unfinished channels before writing.' :
    memory.demo ? 'Read the scanner or import a CSV before writing.' : '';
  $('#cancel-transfer').hidden = !transferring;
  $('#cancel-transfer').disabled = cancelled;
  $('#volume').disabled = $('#squelch').disabled = transferring || controlling;
}

function render() {
  $('#banks-wrap').hidden = $('#channels-view').hidden = view !== 'channels';
  $('#settings-view').hidden = view !== 'settings';
  for (const button of $$('[data-view]')) {
    if (button.dataset.view === view) button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  }
  renderBanks();
  renderChannels();
  if (view === 'settings') renderSettings();
  renderState();
  renderLCD();
}

async function saveFile() {
  if (transferring) { toast('Wait for the transfer to finish.',true); return; }
  if (draftCount()) { toast('Finish or clear the unfinished channels before exporting.',true); return; }
  const filename = datedFilename(new Date(), 'csv');
  const blob = new Blob([exportCsv(memory)], { type:'text/csv;charset=utf-8' });
  try {
    if (window.showSaveFilePicker) {
      try {
        const file = await window.showSaveFilePicker({ suggestedName:filename, types:[{ description:'CSV backup', accept:{ 'text/csv':['.csv'] } }] });
        const stream = await file.createWritable();
        await stream.write(blob);
        await stream.close();
        toast('CSV saved.');
        return;
      } catch (error) {
        if (error.name === 'AbortError') return;
        if (!['SecurityError','NotAllowedError','TypeError'].includes(error.name)) throw error;
      }
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = filename; link.click();
    setTimeout(() => URL.revokeObjectURL(url),3000);
    toast('CSV download started.');
  } catch (error) { toast(error.message,true); }
}

function renderLCD() {
  const top = $('#lcd-top'), display = $('#lcd-text'), bottom = $('#lcd-bottom');
  if (radio) {
    top.textContent = screen ? '' : 'USB';
    display.replaceChildren();
    if (screen) {
      for (const row of screen.rows) {
        const line = document.createElement('div');
        line.className = row.large ? 'lcd-line large' : 'lcd-line';
        [...row.text].forEach((char,i) => {
          if (row.attributes?.[i] === '*') {
            const mark = document.createElement('mark');
            mark.textContent = char;
            line.append(mark);
          } else line.append(char);
        });
        display.append(line);
      }
    } else if (reception?.frequency) {
      const strong = document.createElement('strong');
      strong.textContent = reception.frequency;
      display.append(strong,reception.name || reception.mode || '');
    } else display.textContent = transferring ? 'Remote mode' : 'Waiting for scanner LCD…';
    bottom.textContent = screen?.signal != null ? (screen.receiving ? 'RX ' : '') + '▂▃▄▅▆'.slice(0,screen.signal) :
      (reception?.receiving ? 'RX' : '');
  } else {
    const entry = memory.channels[demo.slot];
    top.innerHTML = '<span>' + (demo.func ? 'F · ' : '') + demo.mode + '</span><span>' +
      (demo.mode === 'SEARCH' ? 'SRCH' : 'CH ' + pad(demo.slot)) + '</span>';
    if (demo.menu >= 0) {
      display.textContent = demoMenus.slice(Math.max(0,demo.menu - 2),demo.menu + 2)
        .map(item => (item === demoMenus[demo.menu] ? '› ' : '  ') + item).join('\n');
    } else {
      const frequency = demo.digits || (demo.mode === 'SEARCH' ? mhz(1180000 + (demo.slot - 1) * 125) : entry ? mhz(entry.units) : '—');
      const name = demo.level ? 'Adjust ' + demo.level : demo.mode === 'SEARCH' ? 'Custom search' : entry?.name || 'Local receiver';
      display.innerHTML = '<strong>' + esc(frequency) + '</strong>' + esc(name);
    }
    bottom.innerHTML = '<span>' + (demo.mode === 'SEARCH' ? 'S' : 'B') + ': ' + BANKS.map(n =>
      '<span class="' + (memory.banks[n]?.enabled === false ? 'lcd-mark' : '') + '">' + n % 10 + '</span>').join('') +
      '</span><span>' + esc(entry?.mode ?? '') + (entry?.locked ? ' L/O' : '') + '</span>';
  }
  for (const key of ['hold','scan','search','func','menu']) {
    const active = !radio && (key === 'func' ? demo.func : key === 'menu' ? demo.menu >= 0 : demo.mode.toLowerCase() === key);
    $('[data-key="' + key + '"]').setAttribute('aria-pressed',active);
  }
  for (const [name,id] of [['volume','VOL'],['squelch','SQL']]) {
    const input = $('#' + name);
    if (input !== document.activeElement) input.value = radio ? liveLevels[id] : memory.settings[id]?.[0] ?? liveLevels[id];
    $('#' + name + '-value').textContent = input.value;
  }
}

function toggleDemoBank(number) {
  const entry = memory.banks[number] ?? { name:'', enabled:true };
  const enabled = entry.enabled === false;
  if (!enabled && BANKS.every(n => n === number || memory.banks[n]?.enabled === false)) {
    toast('Keep at least one bank enabled.',true);
    return;
  }
  memory.banks[number] = { ...entry, enabled };
  saveEdit();
}

function demoKey(key, long) {
  const entry = memory.channels[demo.slot];
  if (key === 'func') {
    demo.func = !demo.func;
    renderLCD();
    return;
  }
  if (key === 'hold' || key === 'enter') {
    if (demo.digits) {
      const number = Number(demo.digits);
      if (Number.isInteger(number) && number >= 1 && number <= 500) demo.slot = number;
      demo.mode = 'HOLD';
    } else if (demo.menu >= 0) {
      if (demo.menu === 0) { revealChannel(demo.slot); demo.menu = -1; renderLCD(); return; }
      if (demo.menu === 1) { view = 'channels'; render(); $('#bank-name').focus(); demo.menu = -1; renderLCD(); return; }
      const id = ['PRI','BLT','CNT'][demo.menu-2];
      demo.menu = -1; renderLCD(); revealSetting(id); return;
    } else if (key === 'hold') demo.mode = demo.mode === 'HOLD' ? 'SCAN' : 'HOLD';
    else if (demo.func) { demo.func = false; revealChannel(demo.slot); return; }
    demo.digits = ''; demo.menu = -1;
  } else if (key === 'scan' || key === 'search') {
    demo.mode = key.toUpperCase(); demo.digits = ''; demo.menu = -1;
  } else if (key === 'menu') {
    demo.menu = demo.menu < 0 ? 0 : -1; demo.digits = '';
  } else if (key === 'knob') {
    demo.level = demo.level ? '' : demo.func ? 'squelch' : 'volume';
  } else if (key === 'up' || key === 'down') {
    const delta = key === 'up' ? 1 : -1;
    if (demo.menu >= 0) demo.menu = (demo.menu + delta + demoMenus.length) % demoMenus.length;
    else if (demo.level) {
      const id = demo.level === 'volume' ? 'VOL' : 'SQL';
      const current = Number(memory.settings[id]?.[0] ?? liveLevels[id]);
      memory.settings[id] = [String(Math.max(0,Math.min(15,current + delta)))];
      saveEdit();
    } else demo.slot = (demo.slot + delta + 499) % 500 + 1;
  } else if (key === 'lockout' && entry) {
    entry.locked = long ? 1 : Number(!entry.locked);
    saveEdit();
    const checkbox = $(`tr[data-slot="${demo.slot}"] [data-field=locked]`);
    if (checkbox && !readDraft(demo.slot)) checkbox.checked = Boolean(entry.locked);
  } else if (/^\d$/.test(key) && demo.mode === 'SCAN') {
    toggleDemoBank(Number(key) || 10);
  } else if (/^[0-9.]$/.test(key)) demo.digits = (demo.digits + key).slice(-9);
  demo.func = false;
  if (!['knob','up','down'].includes(key)) demo.level = '';
  renderBanks();
  renderLCD();
}

async function perform(operation) {
  if (!radio || transferring || controlling) return;
  const device = radio;
  controlling = true;
  renderState();
  try { await polling; await operation(device); }
  catch (error) { toast(error.message,true); }
  finally { controlling = false; renderState(); }
}

function tune(n) {
  if (!radio) {
    demo.slot = n; demo.mode = 'HOLD'; demo.digits = ''; demo.menu = -1;
    renderLCD();
    return;
  }
  void perform(async device => {
    await device.key('scan');
    await device.key('hold');
    for (const digit of String(n)) await device.key(digit);
    await device.key('hold');
  });
}

async function poll(device) {
  try { screen = decodeScreen(await device.command('STS', { timeout:480 })); }
  catch {
    screen = null;
    if (transferring || controlling || radio !== device) return;
    try {
      const data = await device.command('GLG',{ timeout:480 });
      const raw = data[0]?.trim() ?? '';
      reception = {
        frequency: raw.includes('.') ? raw : Number(raw) > 0 ? mhz(raw) : '',
        mode:data[1]?.trim(), name:data[6]?.trim() || data[5]?.trim(), receiving:data[7] === '1',
      };
    } catch { reception = null; }
  }
  if (++ticks === 1 || ticks % 12 === 0) {
    for (const id of ['VOL','SQL']) {
      if (transferring || controlling || radio !== device) break;
      try { [liveLevels[id]] = await device.getSetting(id); } catch {}
    }
  }
  if (radio === device) renderLCD();
}

setInterval(() => {
  if (radio && !transferring && !controlling && !polling && !document.hidden) {
    polling = poll(radio).finally(() => { polling = null; });
  }
  if (!radio && demo.mode === 'SCAN' && !demo.digits && demo.menu < 0) {
    const available = Object.values(memory.channels).filter(entry => entry && !entry.locked && memory.banks[bankOf(entry.number)]?.enabled !== false);
    if (available.length) demo.slot = available.find(entry => entry.number > demo.slot)?.number ?? available[0].number;
    renderLCD();
  }
},500);

async function connect() {
  if (radio) {
    const device = radio;
    radio = null;
    connecting = true; renderState();
    await device.close();
    connecting = false;
    status(connectionHint);
    render();
    return;
  }
  if (!window.isSecureContext || !navigator.serial || document.permissionsPolicy?.allowsFeature('serial') === false) {
    setup(true);
    toast('Open the public URL directly in desktop Chrome or Edge for USB serial.',true);
    return;
  }
  connecting = true; renderState();
  try {
    const port = await navigator.serial.requestPort();
    const device = new Radio(port, () => {
      if (radio !== device) return;
      radio = null; cancelled = true;
      void device.close();
      status('The scanner disconnected.');
      render(); toast('The scanner disconnected.',true);
    });
    baud = $('#baud').value;
    await device.open(baud === 'auto' ? baudRates : [Number(baud)]);
    radio = device;
    if (memory.demo && !memory.demoEdited) {
      memory = emptyMemory();
      bank = 1;
      persist();
    }
    screen = reception = scannerBankFlags = null;
    ticks = 0;
    status(memory.demo ? 'Connected. Export your demo edits to keep them, then read the scanner to load its programming.' :
      'Connected. Read the scanner to load its programming.');
    toast('Connected to ' + device.model + '.');
  } catch (error) {
    if (error.name !== 'NotFoundError') toast(error.message,true);
  } finally { connecting = false; render(); }
}

function checkCancel() {
  if (cancelled) throw new DOMException('Transfer cancelled.','AbortError');
}
function advance(text) {
  const progress = $('#progress');
  progress.value++;
  status(text + ' · ' + progress.value + ' of ' + progress.max);
}

async function readScanner(device, plan) {
  const incoming = emptyMemory();
  let skipped = 0;
  await device.program(async () => {
    checkCancel();
    const flags = await device.getBanks();
    for (const n of plan.banks) incoming.banks[n] = { name: memory.banks[n]?.name || '', enabled:flags[n-1] };
    for (const number of plan.slots) {
      checkCancel();
      advance('Reading channel ' + pad(number));
      incoming.channels[number] = await device.getChannel(number);
    }
    for (const id of plan.settings) {
      checkCancel();
      advance('Reading ' + settingName(id));
      try { incoming.settings[id] = await device.getSetting(id); }
      catch (error) {
        if (!(error instanceof RadioReplyError)) throw error;
        skipped++;
      }
    }
  });
  checkCancel();
  scannerBankFlags = BANKS.map(n => incoming.banks[n].enabled);
  if (memory.demo) memory = emptyMemory();
  for (const number of plan.slots) delete memory.drafts?.[number];
  if (!draftCount()) delete memory.drafts;
  for (const id of plan.settings) delete memory.settings[id];
  for (const key of ['channels','banks','settings']) Object.assign(memory[key],incoming[key]);
  memory.model = device.model;
  memory.demo = false;
  persist();
  return 'Read ' + plan.slots.length + ' channel slots, ' + plan.banks.length + ' banks, and ' + Object.keys(incoming.settings).length + ' settings.' +
    (skipped ? ' ' + skipped + ' unavailable settings skipped.' : '');
}

function sameChannel(a,b) {
  if (!a || !b) return a === b;
  return ['name','units','mode','tone','delay','locked','priority'].every(key => a[key] === b[key]);
}

async function writeScanner(device, plan) {
  let changes = 0;
  const skipped = [];
  async function writeSetting(id) {
    checkCancel();
    advance('Checking ' + settingName(id));
    let original;
    try { original = await device.getSetting(id); }
    catch (error) {
      if (!(error instanceof RadioReplyError)) throw error;
      skipped.push(id);
      return;
    }
    const desired = memory.settings[id];
    if (original.join('|') === desired.join('|')) return;
    await device.putSetting(id,desired);
    const readback = await device.getSetting(id);
    if (readback.join('|') !== desired.join('|')) throw new Error(settingName(id) + ' returned a different value after writing.');
    changes++;
  }
  await device.program(async () => {
    checkCancel();
    let desiredBanks;
    if (plan.banks.length) {
      const current = await device.getBanks();
      scannerBankFlags = current;
      desiredBanks = [...current];
      for (const n of plan.banks) desiredBanks[n-1] = memory.banks[n].enabled;
      if (!desiredBanks.some(Boolean)) throw new Error('This would disable every scan bank. Keep at least one enabled.');
      if (desiredBanks.join() === current.join()) desiredBanks = null;
    }
    if (plan.settings.includes('BPL')) await writeSetting('BPL');
    for (const number of plan.slots) {
      checkCancel();
      advance('Checking channel ' + pad(number));
      const desired = memory.channels[number];
      if (sameChannel(desired,await device.getChannel(number))) continue;
      await device.putChannel(number,desired);
      const actual = await device.getChannel(number);
      if (!sameChannel(desired,actual)) {
        if (actual && desired && actual.units !== desired.units) {
          throw new Error('Channel ' + number + ' was stored at ' + mhz(actual.units) + ' MHz. Check the band plan and channel step.');
        }
        throw new Error('Channel ' + number + ' read back differently. Read the scanner to inspect the stored value.');
      }
      changes++;
    }
    for (const id of plan.settings) if (id !== 'BPL') await writeSetting(id);
    if (desiredBanks) {
      checkCancel();
      status('Writing scan bank settings…');
      await device.putBanks(desiredBanks);
      scannerBankFlags = await device.getBanks();
      if (scannerBankFlags.join() !== desiredBanks.join()) throw new Error('The scan bank settings read back differently.');
      changes++;
    }
  });
  return 'Write complete. ' + changes + ' changes verified.' + (skipped.length ? ' Unavailable settings skipped: ' + skipped.join(', ') + '.' : '');
}

async function transfer(write, plan) {
  if (!radio || transferring || controlling) return;
  const device = radio;
  transferring = true; cancelled = false;
  const progress = $('#progress');
  progress.max = Math.max(1,plan.slots.length + plan.settings.length);
  progress.value = 0; progress.hidden = false;
  status(write ? 'Preparing to write…' : 'Preparing to read…');
  renderState();
  try {
    await polling;
    const result = await (write ? writeScanner(device,plan) : readScanner(device,plan));
    status(result); toast(result);
  } catch (error) {
    const message = error.message + (write ? ' Changes already accepted may still be on the scanner.' : ' The local workspace was kept.');
    status(message); toast(message,error.name !== 'AbortError');
  } finally {
    transferring = false; cancelled = false; progress.hidden = true;
    render();
  }
}

function startTransfer(write) {
  if (!radio) return;
  const plan = { slots:SLOTS, banks:BANKS, settings:SETTING_IDS };
  if (write) {
    plan.slots = plan.slots.filter(n => has(memory.channels,n));
    plan.settings = plan.settings.filter(id => has(memory.settings,id));
    plan.banks = plan.banks.filter(n => typeof memory.banks[n]?.enabled === 'boolean');
    if (![plan.slots,plan.banks,plan.settings].some(group => group.length)) {
      toast('Read the scanner, import a CSV, or add programming before writing.',true);
      return;
    }
    const empty = plan.slots.filter(n => memory.channels[n] === null).length;
    const model = memory.model && memory.model !== radio.model ? ' This backup came from ' + memory.model + '.' : '';
    confirmInline('Write to ' + radio.model + '?', 'Apply up to ' + plan.slots.length + ' channel slots, ' +
      plan.settings.length + ' settings, and ' + plan.banks.length + ' bank enable states.' +
      (empty ? ' ' + empty + ' slots marked empty can clear scanner channels.' : '') + model + ' Export a backup first.',
      'Write scanner', () => { void transfer(true,plan); });
  } else {
    const existing = [memory.channels, memory.banks, memory.settings, memory.drafts ?? {}].some(group => Object.keys(group).length);
    if (existing) confirmInline('Read scanner memory?',
      'This reads all 500 channel slots, 10 bank enable states, and supported scanner settings. Export a CSV first to keep your current edits.',
      'Read scanner', () => { void transfer(false,plan); });
    else void transfer(false,plan);
  }
}

$('#digits').innerHTML = ['1','2','3','4','5','6','7','8','9','.','0','enter'].map(key =>
  '<button data-key="' + key + '"' + (key === 'enter' ? ' aria-label="Program or enter"' : key === '.' ? ' aria-label="Decimal point or no"' : '') +
  '>' + (key === 'enter' ? 'PGM/E' : key === '.' ? '. / NO' : key) + '</button>').join('');

const baudRates = [57600,115200,9600,38400,19200,4800];
$('#baud').insertAdjacentHTML('beforeend',options(baudRates.map(rate => [rate,rate]),'auto'));
$('#digits').innerHTML = ['1','2','3','4','5','6','7','8','9','.','0','enter'].map(key =>
  '<button data-key="' + key + '"' + (key === 'enter' ? ' aria-label="Program or enter"' : key === '.' ? ' aria-label="Decimal point or no"' : '') +
  '>' + (key === 'enter' ? 'PGM/E' : key === '.' ? '. / NO' : key) + '</button>').join('');

let pointerKey, pointerTime = 0;
$('#radio-keys').onpointerdown = event => { pointerKey = event.target.closest('button'); pointerTime = performance.now(); };
$('#radio-keys').onclick = event => {
  const button = event.target.closest('[data-key]');
  if (!button) return;
  const key = button.dataset.key;
  const long = event.detail > 0 && button === pointerKey && performance.now() - pointerTime > 500;
  pointerKey = null;
  if (radio) void perform(device => device.key(key,long));
  else demoKey(key,long);
};

const rotary = $('#rotary');
let rotation = 0, rotaryQueue = 0, dragAngle = null, dragRemainder = 0, dragged = false;
let rotaryRunning = false;
function turn(amount) {
  rotation += amount * 18;
  rotary.style.setProperty('--rotation', rotation + 'deg');
  if (!radio) {
    for (let n = 0; n < Math.abs(amount); n++) demoKey(amount > 0 ? 'up' : 'down',false);
    return;
  }
  rotaryQueue = Math.max(-24,Math.min(24,rotaryQueue + amount));
  if (controlling || transferring || connecting) {
    if (!rotaryRunning) rotaryQueue = 0;
    return;
  }
  rotaryRunning = true;
  void perform(async device => {
    try {
      while (rotaryQueue && radio === device) {
        const step = Math.sign(rotaryQueue);
        rotaryQueue -= step;
        await device.key(step > 0 ? 'up' : 'down');
      }
    } finally { rotaryQueue = 0; rotaryRunning = false; }
  });
}
function dialAngle(event) {
  const bounds = rotary.getBoundingClientRect();
  return Math.atan2(event.clientY - bounds.y - bounds.height / 2,event.clientX - bounds.x - bounds.width / 2);
}
rotary.onpointerdown = event => {
  if (!event.isPrimary || event.button !== 0) return;
  dragAngle = dialAngle(event);
  dragRemainder = 0;
  dragged = false;
  rotary.setPointerCapture(event.pointerId);
};
rotary.onpointermove = event => {
  if (dragAngle === null || !rotary.hasPointerCapture(event.pointerId)) return;
  const angle = dialAngle(event);
  dragRemainder += Math.atan2(Math.sin(angle-dragAngle),Math.cos(angle-dragAngle));
  dragAngle = angle;
  const steps = Math.trunc(dragRemainder / (Math.PI/10));
  if (steps) {
    dragged = true;
    dragRemainder -= steps * Math.PI/10;
    turn(steps);
  }
};
rotary.onlostpointercapture = () => { dragAngle = null; };
rotary.onclick = event => {
  if (event.detail && dragged) { dragged = false; return; }
  if (radio) void perform(device => device.key('knob'));
  else demoKey('knob',false);
};
rotary.onkeydown = event => {
  if (!['ArrowRight','ArrowUp','ArrowLeft','ArrowDown'].includes(event.key)) return;
  event.preventDefault();
  turn(event.key === 'ArrowUp' || event.key === 'ArrowRight' ? 1 : -1);
};
rotary.addEventListener('wheel', event => {
  if (!event.deltaY || rotary.disabled || event.ctrlKey) return;
  event.preventDefault();
  turn(event.deltaY < 0 ? 1 : -1);
}, { passive:false });

$('#banks').onclick = event => {
  const button = event.target.closest('[data-bank]');
  if (!button || transferring || connecting || controlling) return;
  const number = Number(button.dataset.bank);
  const changedBank = bank !== number;
  bank = number;
  if (!radio) toggleDemoBank(number);
  render();
  if (changedBank) $('.table-wrap').scrollTop = 0;
  if (radio) void perform(async device => {
    const flags = await device.pressScanBank(number);
    scannerBankFlags = flags;
    for (const n of BANKS) {
      if (n === number || memory.banks[n]?.enabled === undefined) {
        memory.banks[n] = { name:'', ...memory.banks[n], enabled:flags[n-1] };
      }
    }
    persist();
    renderBanks();
    toast('Bank ' + bankLabel(number) + (flags[number-1] ? ' scan on.' : ' scan off.'));
  });
};
$('#bank-name').onchange = event => {
  memory.banks[bank] = { ...memory.banks[bank], name:event.target.value.trim() };
  saveEdit();
  renderBanks();
};
$('.tabs').onclick = event => {
  const button = event.target.closest('[data-view]');
  if (!button || transferring) return;
  view = button.dataset.view;
  render();
};
$('#rows').onchange = event => {
  if (!event.target.matches('[data-field]') || transferring) return;
  commitRow(event.target.closest('tr'));
};
$('#rows').onkeydown = event => {
  if (event.key === 'Enter' && event.target.matches('input:not([type=checkbox])')) {
    event.preventDefault();
    const next = event.target.closest('tr').nextElementSibling;
    if (next) next.querySelector('[data-field="' + event.target.dataset.field + '"]').focus();
    else event.target.blur();
  }
};
$('#rows').onclick = event => {
  const button = event.target.closest('button');
  if (!button || transferring) return;
  if (button.dataset.tune) tune(Number(button.dataset.tune));
  if (!button.dataset.clear) return;
  const number = Number(button.dataset.clear);
  if (memory.channels[number]) memory.channels[number] = null;
  delete memory.drafts?.[number];
  if (!draftCount()) delete memory.drafts;
  saveEdit();
  button.closest('tr').outerHTML = channelRow(number);
  $('#ch' + number + '-name').focus({ preventScroll:true });
  renderCounts();
  renderState();
  if (!radio && demo.slot === number) renderLCD();
};

$('#settings-fields').onsubmit = event => {
  event.preventDefault();
  if (transferring) return;
  const form = event.target;
  const id = form.dataset.setting;
  const data = new FormData(form);
  const message = form.querySelector('[role=status]');
  try {
    memory.settings[id] = validateSetting(id,settingFields(id).map((_,index) => data.get(String(index))));
    saveEdit();
    form.querySelector('[data-unset]').disabled = false;
    message.hidden = true;
    toast(settingName(id) + ' saved locally.');
  } catch (error) {
    message.textContent = error.message;
    message.hidden = false;
  }
};
$('#settings-fields').onclick = event => {
  const button = event.target.closest('[data-unset]');
  if (!button || transferring) return;
  const form = button.closest('form');
  delete memory.settings[form.dataset.setting];
  saveEdit();
  for (const input of form.querySelectorAll('input, select')) input.value = '';
  form.querySelector('[role=status]').hidden = true;
  button.disabled = true;
};

$('#help').onclick = () => setup();
$('#connect').onclick = connect;
$('#export').onclick = () => { void saveFile(); };
$('#import').onclick = () => { $('#file').value = ''; $('#file').click(); };
$('#file').onchange = event => { void readFile(event.target.files[0]); };
$('#read').onclick = () => startTransfer(false);
$('#write').onclick = () => startTransfer(true);
$('#cancel-transfer').onclick = () => { cancelled = true; renderState(); };
$('#confirm-cancel').onclick = clearConfirmation;
$('#confirm-apply').onclick = () => {
  const action = confirmAction;
  clearConfirmation();
  action?.();
};
$('#new-workspace').onclick = () => confirmInline('Start a new workspace?',
  'This clears the local workspace. Export a CSV to keep your current work.',
  'Start empty', () => {
    memory = emptyMemory(); bank = 1; view = 'channels';
    persist(); render();
    if (radio) status('Connected. Read the scanner or add channels to the new workspace.');
  });
$('#demo').onclick = () => confirmInline('Load demo data?',
  'This replaces your local workspace with example channels and settings.',
  'Load demo data', () => {
    memory = demoMemory(); bank = 1; view = 'channels';
    demo = { mode:'HOLD', slot:1, digits:'', func:false, menu:-1, level:'' };
    persist(); render();
    if (radio) status('Demo data is loaded. Read the scanner or import a CSV to enable writes.');
  });
for (const [name,id] of [['volume','VOL'],['squelch','SQL']]) {
  const input = $('#' + name);
  input.oninput = () => { $('#' + name + '-value').textContent = input.value; };
  input.onchange = () => {
    const value = input.value;
    if (radio) void perform(async device => {
      await device.putSetting(id,[value]);
      [liveLevels[id]] = await device.getSetting(id);
      input.value = liveLevels[id]; renderLCD();
    });
    else {
      memory.settings[id] = [value];
      saveEdit();
      if (view === 'settings') renderSettings();
    }
  };
}

async function readFile(file) {
  if (!file) return;
  try {
    if (file.size > 2000000) throw new Error('Choose a CSV under 2 MB.');
    const data = importCsv(await file.text());
    const programmed = Object.values(data.channels).filter(Boolean).length;
    const countSettings = Object.keys(data.settings).length;
    confirmInline('Import ' + file.name + '?',
      'Replace the local workspace with this backup. It contains ' + programmed + ' programmed channels and ' +
      countSettings + ' saved settings, along with its bank records.',
      'Import CSV', () => {
        if (transferring) { toast('Wait for the transfer to finish.',true); return; }
        memory = data;
        bank = 1; view = 'channels';
        persist();
        render();
        toast('CSV imported into the local workspace.');
      });
  } catch (error) { toast(error.message,true); }
}

render();
setupAudioRecording();
