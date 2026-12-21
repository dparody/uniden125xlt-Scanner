export const BANKS = Array.from({ length: 10 }, (_, i) => i + 1);
export const SLOTS = Array.from({ length: 500 }, (_, i) => i + 1);
export const MODES = ['AUTO', 'AM', 'FM', 'NFM'];
export const DELAYS = [-10, -5, 0, 1, 2, 3, 4, 5];
export const bankOf = number => Math.ceil(number / 50);
export const slotsIn = bank => bank ? SLOTS.slice((bank - 1) * 50, bank * 50) : SLOTS;

const ctcss = '67.0 69.3 71.9 74.4 77.0 79.7 82.5 85.4 88.5 91.5 94.8 97.4 100.0 103.5 107.2 110.9 114.8 118.8 123.0 127.3 131.8 136.5 141.3 146.2 151.4 156.7 159.8 162.2 165.5 167.9 171.3 173.8 177.3 179.9 183.5 186.2 189.9 192.8 196.6 199.5 203.5 206.5 210.7 218.1 225.7 229.1 233.6 241.8 250.3 254.1'.split(' ');
const dcs = '023 025 026 031 032 036 043 047 051 053 054 065 071 072 073 074 114 115 116 122 125 131 132 134 143 145 152 155 156 157 162 165 172 174 205 212 223 225 226 243 244 245 246 251 252 255 261 263 265 266 271 274 306 311 315 325 331 332 343 346 351 356 364 365 371 411 412 413 423 431 432 445 446 452 454 455 462 464 465 466 503 506 516 523 526 532 546 565 606 612 624 627 631 632 654 662 664 703 712 723 731 732 734 743 754'.split(' ');
export const TONES = new Map([
  [0, 'None / All'], [127, 'Search'], [240, 'No tone'],
  ...ctcss.map((tone, i) => [i + 64, `${tone} Hz`]),
  ...dcs.map((tone, i) => [i + 128, `DCS ${tone}`]),
]);

export const SETTINGS = {
  BPL: ['Tuning', ['Band plan', [['0','0 · USA'], ['1','1 · Canada / Plan 1'], ['2','2 · Plan 2']]]],
  VOL: ['Receiver', ['Volume', 0, 15]],
  SQL: ['Receiver', ['Squelch', 0, 15]],
  BLT: ['Display & keypad', ['Backlight', [['AO','Always on'], ['AF','Always off'], ['KY','Keypress'], ['SQ','Squelch'], ['KS','Keypress or squelch']]]],
  CNT: ['Display & keypad', ['LCD contrast', 1, 15]],
  KBP: ['Display & keypad', ['Key beep', 0, 99], ['Key lock', [['0','Off'], ['1','On']]]],
  BSV: ['Receiver', ['Battery charging time (hours)', 1, 16]],
  PRI: ['Tuning', ['Priority scan', [['0','Off'], ['1','On'], ['2','Priority only'], ['3','Do not disturb']]]],
  SCO: ['Search & Close Call', ['Search delay', DELAYS.map(n => [String(n), `${n} s`])], ['Tone search', [['0','Off'], ['1','On']]]],
  CLC: ['Search & Close Call', ['Close Call mode', [['0','Off'], ['1','Priority'], ['2','Do not disturb'], ['3','Only']]], ['Alert beep', [['0','Off'], ['1','On']]], ['Alert light', [['0','Off'], ['1','On']]], ['Close Call band mask', 'bits'], ['Include hits in scan', [['0','Off'], ['1','On']]]],
  SSG: ['Search & Close Call', ['Service search mask (0 = enabled)', 'bits']],
  CSG: ['Search & Close Call', ['Custom search mask (0 = enabled)', 'bits']],
  WXS: ['Tuning', ['Weather alert priority (BC125AT)', [['0','Off'], ['1','On']]]],
};
export const SETTING_IDS = [...Object.keys(SETTINGS), ...BANKS.map(n => `CSP:${n}`)];
export const searchFields = [['Lower limit (MHz)', 'freq'], ['Upper limit (MHz)', 'freq']];
export const settingFields = id => SETTINGS[id]?.slice(1) ?? searchFields;

export function frequencyUnits(value) {
  const text = String(value).trim();
  if (!/^\d{1,4}(?:\.\d{1,4})?$/.test(text)) throw new Error('Use MHz with up to four decimal places.');
  const units = Math.round(Number(text) * 10000);
  if (units < 250000 || units > 9600000) throw new Error('Frequency must be between 25 and 960 MHz.');
  return units;
}

export const mhz = units => (Number(units) / 10000).toFixed(4);
export const wireFrequency = units => String(units).padStart(8, '0');

function integer(value, min, max, label) {
  const number = Number(value);
  if (String(value).trim() === '' || !Number.isInteger(number) || number < min || number > max) {
    throw new Error(`${label} must be a whole number from ${min} to ${max}.`);
  }
  return number;
}

export function channel(number, name, frequency, mode = 'AUTO', tone = 0, delay = 2, locked = '0', priority = '0') {
  const slot = integer(number, 1, 500, 'Channel');
  name = String(name).trim();
  if (!/^[\x20-\x2b\x2d-\x7e]{0,16}$/.test(name)) throw new Error('Use up to 16 printable ASCII characters for the name. Commas are reserved by the scanner.');
  const units = frequencyUnits(frequency);
  mode = mode.toUpperCase();
  if (!MODES.includes(mode)) throw new Error(`Unknown modulation ${mode}.`);
  const code = integer(tone, 0, 255, 'Tone code');
  const seconds = integer(delay, -10, 5, 'Delay');
  if (!DELAYS.includes(seconds)) throw new Error('Choose a listed delay.');
  return { number: slot, name, units, mode, tone: code, delay: seconds, locked: integer(locked, 0, 1, 'Lockout'), priority: integer(priority, 0, 1, 'Priority') };
}

export function validateSetting(id, values, imported = false) {
  if (!SETTING_IDS.includes(id)) throw new Error(`Unknown setting ${id}.`);
  const fields = settingFields(id);
  if (values.length !== fields.length) throw new Error(`${id} requires ${fields.length} value(s).`);
  const normalized = fields.map(([name, options, max], i) => {
    const value = String(values[i]).trim();
    if (Array.isArray(options)) {
      if (!options.some(([code]) => code === value)) throw new Error(`Invalid ${name.toLowerCase()} value.`);
      return value;
    }
    if (options === 'bits') {
      const length = id === 'CLC' ? [5,6] : id === 'SSG' ? [7,9,10] : [10];
      if (!/^[01]+$/.test(value) || !length.includes(value.length)) throw new Error(`${name} must contain ${length.join(', ')} binary digits.`);
      return value;
    }
    if (options === 'freq') return wireFrequency(frequencyUnits(imported ? mhz(value) : value));
    return String(integer(value, options, max, name));
  });
  if (id.startsWith('CSP:') && Number(normalized[0]) > Number(normalized[1])) throw new Error('The lower frequency must be at or below the upper frequency.');
  return normalized;
}

export const emptyMemory = () => ({ channels: {}, settings: {}, banks: {}, model: '', demo: false });

export function demoMemory() {
  const memory = emptyMemory();
  const examples = [
    [1,'Tower',118.725,'AM'], [2,'Ground',121.9,'AM'], [3,'Approach',124.35,'AM'],
    [4,'ATIS',127.65,'AM'], [5,'Unicom',122.8,'AM'], [51,'Marine 16',156.8,'FM'],
    [52,'Marine 13',156.65,'FM'], [53,'Marine 9',156.45,'FM'], [101,'Weather 1',162.55,'NFM'],
    [102,'Weather 2',162.4,'NFM'], [103,'Weather 3',162.475,'NFM'], [151,'2m Calling',146.52,'FM'],
  ];
  for (const record of examples) memory.channels[record[0]] = channel(...record);
  memory.banks = Object.fromEntries(BANKS.map(n => [n, { name: ['Airband','Marine','Weather','Amateur'][n-1] ?? '', enabled: n <= 4 }]));
  memory.settings = { VOL: ['8'], SQL: ['2'], BLT: ['KY'], CNT: ['8'], KBP: ['0','0'], PRI: ['0'], SCO: ['2','0'], CSG: ['0000000000'], 'CSP:1': ['01180000','01370000'] };
  memory.demo = true;
  return memory;
}

const csvColumns = ['Type','Index','Name','Frequency MHz','Modulation','Tone Code','Delay','Lockout','Priority','Enabled','Values'];
const quote = value => `"${String(value ?? '').replaceAll('"', '""')}"`;
const row = values => values.map(quote).join(',');
const spreadsheetText = value => /^['=+@-]/.test(value) ? "'" + value : value;
const decodeSpreadsheetText = value => /^'['=+@-]/.test(value) ? value.slice(1) : value;

export function exportCsv(memory) {
  const lines = [row(csvColumns), row(['Workspace','2'])];
  if (memory.model) lines.push(row(['Model', memory.model]));
  for (const number of SLOTS) {
    const entry = memory.channels[number];
    const flags = entry ? ['Channel', number, spreadsheetText(entry.name), mhz(entry.units), entry.mode, entry.tone, entry.delay, entry.locked, entry.priority] :
      [Object.hasOwn(memory.channels, number) ? 'Empty' : 'Unspecified', number];
    lines.push(row(flags));
  }
  for (const number of BANKS) {
    const entry = memory.banks[number] ?? {};
    lines.push(row(['Bank', number % 10, spreadsheetText(entry.name ?? ''), '', '', '', '', '', '', entry.enabled === undefined ? '' : Number(entry.enabled)]));
  }
  for (const id of SETTING_IDS) {
    lines.push(row(['Setting', id, '', '', '', '', '', '', '', '', memory.settings[id]?.join('|') ?? '']));
  }
  return `\ufeff${lines.join('\r\n')}\r\n`;
}

function splitCsv(source) {
  const rows = [];
  let record = [], field = '', quoted = false, closed = false;
  const text = source.replace(/^\ufeff/, '');
  function endField() {
    record.push(field);
    field = '';
    closed = false;
  }
  for (let p = 0; p < text.length; p++) {
    const char = text[p];
    if (quoted) {
      if (char === '"' && text[p + 1] === '"') { field += '"'; p++; }
      else if (char === '"') { quoted = false; closed = true; }
      else field += char;
    } else if (char === '"' && !field && !closed) quoted = true;
    else if (char === ',') endField();
    else if (char === '\r' || char === '\n') {
      endField();
      if (record.some(value => value.trim())) rows.push(record);
      record = [];
      if (char === '\r' && text[p + 1] === '\n') p++;
    } else {
      if (closed || char === '"') throw new Error('A CSV field has misplaced quotation marks.');
      field += char;
    }
  }
  if (quoted) throw new Error('A quoted CSV field is missing its closing quote.');
  endField();
  if (record.some(value => value.trim())) rows.push(record);
  return rows;
}

const headerKey = value => value.toLowerCase().replace(/[^a-z0-9]/g, '');
function csvFlag(value) {
  if (/^(1|true|yes|on|locked)$/i.test(value)) return '1';
  if (/^(0|false|no|off|unlocked)?$/i.test(value)) return '0';
  throw new Error(`Invalid on/off value ${value}.`);
}

function csvTone(value) {
  const tone = value.toUpperCase();
  if (/^(NONE(?: \/ ALL)?|OFF|ALL)?$/.test(tone)) return 0;
  if (/^(SEARCH|SRCH)$/.test(tone)) return 127;
  if (tone === 'NO TONE') return 240;
  const dcsValue = tone.match(/^DCS\s*(\d{1,3})$/);
  if (dcsValue && dcs.includes(dcsValue[1].padStart(3,'0'))) return 128 + dcs.indexOf(dcsValue[1].padStart(3,'0'));
  const ctcssValue = tone.match(/^(?:CTCSS\s*)?(\d+(?:\.\d+)?)(?:\s*HZ)?$/);
  if (ctcssValue && /[.A-Z]/.test(tone)) {
    const index = ctcss.indexOf(Number(ctcssValue[1]).toFixed(1));
    if (index >= 0) return 64 + index;
  }
  if (/^\d{1,3}$/.test(tone)) return Number(tone);
  throw new Error(`Unknown tone ${value}.`);
}

export function importCsv(text) {
  const [header, ...lines] = splitCsv(text);
  if (!header) throw new Error('The CSV file is empty.');
  const columns = header.map(headerKey);
  const completeError = 'Choose a combined CSV backup containing banks, channels, and settings.';
  if (!columns.includes('type') || !columns.includes('index')) throw new Error(completeError);
  const versionRow = lines[0]?.[columns.indexOf('type')]?.trim().toLowerCase() === 'workspace';
  const version = versionRow ? lines[0][columns.indexOf('index')]?.trim() : '';
  if (versionRow && version !== '2') throw new Error('This CSV backup version is unsupported.');
  const slotRecords = new Set();
  const bankRecords = new Set();
  const settingRecords = new Set();
  const result = emptyMemory();
  for (const [i, values] of lines.entries()) {
    if (values.length > header.length) throw new Error(`CSV record ${i+2} contains too many fields.`);
    const pick = (...keys) => (values[columns.findIndex(column => keys.includes(column))] ?? '').trim();
    const kind = pick('type').toLowerCase();
    try {
      if (kind === 'workspace' && i === 0 && version === '2') continue;
      const name = version === '2' ? decodeSpreadsheetText(pick('name')) : pick('name');
      if (kind === 'model') {
        const model = pick('index');
        if (!/^[A-Z0-9-]{1,20}$/.test(model) || result.model) throw new Error('Invalid or duplicate scanner model.');
        result.model = model;
      } else if (kind === 'bank') {
        const number = integer(pick('index'), 0, 10, 'Bank') || 10;
        if (bankRecords.has(number)) throw new Error(`Duplicate bank ${number % 10}.`);
        bankRecords.add(number);
        if (name.length > 32) throw new Error('Bank names can contain up to 32 characters.');
        const enabled = pick('enabled');
        if (name || enabled !== '') result.banks[number] = { name, ...(enabled === '' ? {} : { enabled: csvFlag(enabled) === '1' }) };
      } else if (kind === 'setting') {
        const id = pick('index').toUpperCase();
        if (!SETTING_IDS.includes(id)) throw new Error(`Unknown setting ${id}.`);
        if (settingRecords.has(id)) throw new Error(`Duplicate setting ${id}.`);
        settingRecords.add(id);
        const value = pick('values');
        if (value || version !== '2') result.settings[id] = validateSetting(id, value.split('|'), true);
      } else if (['channel','empty','unspecified'].includes(kind)) {
        const number = integer(pick('index'), 1, 500, 'Channel');
        if (slotRecords.has(number)) throw new Error(`Duplicate channel ${number}.`);
        slotRecords.add(number);
        if (kind === 'unspecified') continue;
        const frequency = pick('frequencymhz','frequency');
        if (kind === 'channel' && !frequency) throw new Error('Enter a frequency or use the Empty record type.');
        result.channels[number] = kind === 'empty' ? null : channel(number, name, frequency, pick('modulation','mode') || 'AUTO',
          csvTone(pick('tonecode','tone')), pick('delay') || 2, csvFlag(pick('lockout','lockedout')), csvFlag(pick('priority')));
      } else throw new Error(`Unknown row type ${kind}.`);
    } catch (error) {
      throw new Error(`CSV record ${i + 2}. ${error.message}`);
    }
  }
  if (![slotRecords,bankRecords,settingRecords].every(records => records.size)) throw new Error(completeError);
  if (version === '2' && (slotRecords.size !== SLOTS.length || bankRecords.size !== BANKS.length || settingRecords.size !== SETTING_IDS.length)) {
    throw new Error('This backup is missing one or more channel, bank, or setting records.');
  }
  return result;
}
