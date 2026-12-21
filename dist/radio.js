import { BANKS, SETTINGS, channel, mhz, wireFrequency, validateSetting } from './memory.js';

export class RadioReplyError extends Error {
  constructor(command, reply) {
    super(`${command.split(',')[0]} · Scanner returned ${reply}.`);
    this.reply = reply;
  }
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const allowed = /^(?:BC125AT|UBC125XLTC?|UBC125XLC)$/;
const keyCodes = { hold: 'H', scan: 'S', search: 'R', func: 'F', up: '>', down: '<', menu: 'M', lockout: 'L', enter: 'E', knob: 'V', '.': '.' };

export class Radio {
  constructor(port, onLost = () => {}) {
    this.port = port;
    this.onLost = onLost;
    this.pending = null;
    this.queue = Promise.resolve();
    this.generation = 0;
    this.buffer = '';
    this.model = '';
    this.version = '';
    this.baudRate = 0;
  }

  async open(rates) {
    for (const baudRate of rates) {
      const generation = ++this.generation;
      try {
        await this.port.open({ baudRate, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none' });
        this.baudRate = baudRate;
        this.reader = this.port.readable.getReader();
        this.writer = this.port.writable.getWriter();
        this.readLoop = this.receive(generation);
        const [model] = await this.command('MDL', { timeout: 650 });
        this.model = model?.trim().toUpperCase().replace(/\s+/g, '') ?? '';
        if (!allowed.test(this.model)) throw new Error(`The USB device reports ${this.model || 'an unknown model'}.`);
        try { [this.version] = await this.command('VER', { timeout: 500 }); } catch { this.version = ''; }
        return;
      } catch (error) {
        await this.close();
        if (this.model || error.name === 'NetworkError' || error.name === 'InvalidStateError') throw error;
      }
    }
    throw new Error('No scanner replied. Turn it on, close other scanner software, and check the USB serial driver.');
  }

  async receive(generation) {
    const reader = this.reader;
    try {
      while (generation === this.generation) {
        const { value, done } = await reader.read();
        if (done) break;
        // Preserve native glyph bytes for LCD decoding.
        this.buffer += String.fromCharCode(...value);
        const segments = this.buffer.split(/[\r\n]+/);
        this.buffer = segments.pop() ?? '';
        if (this.buffer.length > 8192) this.buffer = '';
        for (const line of segments) this.onLine(line);
      }
    } catch {
      // The read loop also ends when USB is unplugged or the driver resets.
    } finally {
      reader.releaseLock();
      if (generation === this.generation) {
        this.pending?.reject(new Error('The scanner disconnected.'));
        this.onLost();
      }
    }
  }

  onLine(line) {
    const pending = this.pending;
    if (!pending) return;
    const [name, ...fields] = line.split(',');
    const last = (fields.at(-1) ?? '').trim();
    if (['ERR','NG'].includes(name) || (name === pending.name && ['ERR','NG'].includes(last))) {
      pending.reject(new RadioReplyError(pending.wire, ['ERR','NG'].includes(name) ? name : last));
    } else if (name === pending.name) {
      if (pending.ack) {
        if (last === 'OK') pending.resolve([]);
      } else if (fields.length && last !== 'OK' && pending.accept(fields)) pending.resolve(fields);
    }
  }

  command(wire, { ack = false, timeout = 850, accept = () => true } = {}) {
    if (!/^[\x20-\x7e]+$/.test(wire)) return Promise.reject(new Error('The scanner command contains unsupported characters.'));
    const generation = this.generation;
    const result = this.queue.then(async () => {
      if (generation !== this.generation || !this.writer) throw new Error('The scanner is disconnected.');
      if (this.cooldownUntil > Date.now()) await pause(this.cooldownUntil - Date.now());
      if (generation !== this.generation || !this.writer) throw new Error('The scanner is disconnected.');
      return new Promise((resolve, reject) => {
        const name = wire.split(',')[0];
        const finish = callback => value => {
          if (this.pending !== pending) return;
          clearTimeout(timer);
          this.pending = null;
          callback(value);
        };
        const timer = setTimeout(() => {
          this.cooldownUntil = Date.now() + 200;
          pending.reject(new Error(`${name} · The scanner did not respond.`));
        }, timeout);
        const pending = { name, wire, accept, ack, resolve: finish(resolve), reject: finish(reject) };
        this.pending = pending;
        this.writer.write(new TextEncoder().encode(`${wire}\r`)).catch(pending.reject);
      });
    });
    this.queue = result.catch(() => {});
    return result;
  }

  async close() {
    ++this.generation;
    this.pending?.reject(new Error('The scanner disconnected.'));
    await this.reader?.cancel().catch(() => {});
    await this.readLoop;
    this.writer?.releaseLock();
    this.reader = this.writer = this.readLoop = null;
    this.buffer = '';
    this.cooldownUntil = 0;
    await this.port.close().catch(() => {});
  }

  async key(key, long = false) {
    const code = keyCodes[key] ?? (/^\d$/.test(key) ? key : '');
    if (!code) throw new Error('Unknown scanner key.');
    try {
      await this.command(`KEY,${code},${long ? 'L' : 'P'}`, { ack: true });
    } catch (error) {
      if (error.reply !== 'ERR' || long) throw error;
      await this.command(`KEY,${code}`, { ack: true });
    }
    await pause(85);
  }

  async program(operation) {
    let failure;
    try {
      await this.command('PRG', { ack: true });
      return await operation();
    } catch (error) {
      failure = error;
      if (error.message.startsWith('PRG') && error.reply === 'NG') throw new Error('The scanner is in a menu or entry mode. Return to scanning or hold and retry.');
      throw error;
    } finally {
      if (!failure?.reply || !failure.message.startsWith('PRG')) {
        try { await this.command('EPG', { ack: true }); }
        catch (error) {
          if (this.writer) throw new Error(`${failure ? `${failure.message} ` : ''}Could not exit programming mode. Check the scanner and reconnect.`);
          if (!failure) throw error;
        }
      }
    }
  }

  async getChannel(number) {
    const fields = await this.command(`CIN,${number}`, { accept: values => Number(values[0]) === number });
    const [, name, frequency, mode, tone, delay, lockout, priority] = fields.map(value => value.trim());
    if (fields.length < 8 || !/^-?\d+$/.test(frequency)) throw new Error(`Channel ${number} returned an invalid memory record.`);
    if (Number(frequency) <= 0) return null;
    return channel(number, name, mhz(frequency), mode || 'AUTO', tone || 0, delay || 2, lockout || 0, priority || 0);
  }

  async putChannel(number, entry) {
    if (!entry) {
      await this.command(`DCH,${number}`, { ack: true, timeout: 1500 });
      return;
    }
    const { name, units, mode, tone, delay, locked, priority } = entry;
    await this.command(`CIN,${number},${name || ' '},${wireFrequency(units)},${mode},${tone},${delay},${locked},${priority}`, { ack: true, timeout: 1500 });
  }

  async getBanks() {
    const [mask] = await this.command('SCG');
    if (!/^[01]{10}$/.test(mask.trim())) throw new Error('The scanner returned an invalid bank mask.');
    return BANKS.map(n => mask.trim()[n-1] === '0');
  }

  async pressScanBank(number) {
    // A digit enters a channel number in Hold and toggles a search range in Search.
    await this.key('scan');
    await this.key(String(number % 10));
    try {
      // The LCD's active bank digit blinks, so verify with the saved bank mask.
      return await this.program(() => this.getBanks());
    } finally {
      if (this.writer) await this.key('scan');
    }
  }

  async putBanks(banks) {
    if (!banks.some(Boolean)) throw new Error('Keep at least one scanner bank enabled.');
    await this.command(`SCG,${banks.map(flag => flag ? '0' : '1').join('')}`, { ack: true });
  }

  async getSetting(id) {
    const [name, index] = id.split(':');
    const fields = await this.command(index ? `${name},${index}` : name, { accept: values => !index || Number(values[0]) === Number(index) });
    const values = index ? fields.slice(1,3) : fields.slice(0, SETTINGS[id].length - 1);
    return validateSetting(id, values, true);
  }

  async putSetting(id, values) {
    const [name, index] = id.split(':');
    const verified = validateSetting(id, values, true);
    await this.command([name, ...(index ? [index] : []), ...verified].join(','), { ack: true });
  }
}

const glyphs = new Map([
  ['\x8d\x8e\x8f\x90', 'HOLD'], ['\xc1\xc2\xc3\xc4', 'SRCH'], ['\x98\x99\x9a', 'AM'],
  ['\x9b\x9c', 'FM'], ['\x9d\x9e', 'NFM'], ['\x9f\xa0', 'WFM'],
]);

function lcdAscii(text) {
  for (const [glyph, caption] of glyphs) text = text.replaceAll(glyph, caption);
  return text.replace(/[^\x20-\x7e]/g, ' ').trimEnd();
}

export function decodeScreen(fields) {
  const [form, ...data] = fields;
  if (!/^[01]{1,8}$/.test(form.trim())) throw new Error('The scanner returned an unrecognized LCD layout.');
  const tail = data.slice(-9);
  const knownTail = tail.length === 9 && /^[01]$/.test(tail[0]) && /^[01]$/.test(tail[1]) && /^[0-5]$/.test(tail[6]) && /^[0-3]$/.test(tail[8]) && data.length - 9 >= 2 && (data.length - 9) % 2 === 0;
  const count = knownTail ? (data.length - 9) / 2 : Math.min(form.trim().length, Math.floor(data.length / 2));
  if (!count) throw new Error('The scanner returned an empty LCD frame.');
  const rows = Array.from({ length: count }, (_, i) => ({ text: lcdAscii(data[2*i]), attributes: data[2*i+1], large: form.trim()[i] === '1' }));
  return { rows, signal: knownTail ? Number(tail[6]) : null, receiving: knownTail && tail[0] === '1' };
}
