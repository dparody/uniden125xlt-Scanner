import { datedFilename } from './filenames.js';

export function recordingFormat(type) {
  if (type.startsWith('audio/ogg')) return 'ogg';
  if (type.startsWith('audio/mp4')) return 'm4a';
  return 'webm';
}

export function recordingDuration(milliseconds) {
  const seconds = Math.max(0,Math.floor(milliseconds / 1000));
  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  return parts.slice(parts[0] ? 0 : 1).map(n => String(n).padStart(2,'0')).join(':');
}

export function setupAudioRecording() {
  const get = id => document.getElementById(id);
  const devices = navigator.mediaDevices;
  const picker = get('audio-input');
  const allow = get('audio-allow');
  const record = get('record');
  const stop = get('stop-recording');
  const time = get('record-time');
  const message = get('record-status');
  const playback = get('record-preview');
  const save = get('save-audio');
  const discard = get('discard-audio');
  let recorder, stream, timer, url;
  let pending = false;
  let active = false;
  let saved = true;
  let started = 0;

  if (!devices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    allow.disabled = true;
    message.textContent = 'Open the public site in desktop Chrome or Edge to record audio.';
    return;
  }

  function controls() {
    picker.disabled = allow.disabled = pending || active;
    record.disabled = pending || active || !picker.value || !saved;
    stop.disabled = !active || recorder?.state !== 'recording';
    discard.disabled = pending || active;
  }

  function release(input) {
    for (const track of input?.getTracks() ?? []) track.stop();
  }

  async function enumerate() {
    const selected = picker.value;
    const available = (await devices.enumerateDevices()).filter(input => input.kind === 'audioinput' && input.deviceId);
    picker.replaceChildren(new Option('Choose an input',''));
    for (const [index,input] of available.entries()) {
      picker.add(new Option(input.label || 'Audio input ' + (index+1),input.deviceId));
    }
    if (available.some(input => input.deviceId === selected)) picker.value = selected;
    return available.length;
  }

  function errorMessage(error) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') return 'Allow microphone or line-in access in your browser to use the audio input.';
    if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') return 'The audio input is unavailable. Reconnect it and select Find inputs.';
    return error.message || 'Audio recording failed.';
  }

  allow.onclick = async () => {
    let permissionStream;
    pending = true;
    controls();
    try {
      permissionStream = await devices.getUserMedia({ audio:true, video:false });
      const found = await enumerate();
      message.textContent = found ? 'Select the line-in or interface connected to the scanner.' : 'No audio input was found.';
    } catch (error) { message.textContent = errorMessage(error); }
    finally { release(permissionStream); pending = false; controls(); }
  };

  picker.onchange = controls;
  record.onclick = async () => {
    if (pending || active || !picker.value || !saved) return;
    pending = true;
    controls();
    try {
      stream = await devices.getUserMedia({
        audio: { deviceId:{ exact:picker.value }, echoCancellation:false, autoGainControl:false, noiseSuppression:false },
        video:false,
      });
      const supported = ['audio/webm;codecs=opus','audio/ogg;codecs=opus','audio/mp4'].find(type => MediaRecorder.isTypeSupported(type));
      recorder = new MediaRecorder(stream,supported ? { mimeType:supported } : {});
      const chunks = [];
      let failed = false;
      const createdAt = new Date();
      recorder.addEventListener('dataavailable', event => { if (event.data.size) chunks.push(event.data); });
      recorder.addEventListener('error', event => {
        failed = true;
        message.textContent = errorMessage(event.error ?? new Error('Recording was interrupted.'));
      });
      recorder.addEventListener('stop', () => {
        clearInterval(timer);
        time.textContent = recordingDuration(performance.now() - started);
        release(stream);
        stream = null;
        active = false;
        const type = recorder.mimeType || chunks[0]?.type || supported || 'audio/webm';
        if (chunks.length) {
          if (url) URL.revokeObjectURL(url);
          url = URL.createObjectURL(new Blob(chunks,{ type }));
          playback.src = url;
          playback.hidden = false;
          save.href = url;
          save.download = datedFilename(createdAt, recordingFormat(type));
          save.hidden = false;
          discard.hidden = false;
          saved = false;
          message.textContent = failed ? 'Recording interrupted. You can save the captured audio.' : 'Recording ready to play or save.';
        } else if (!failed) message.textContent = 'No audio was captured. Check your input and try again.';
        controls();
      },{ once:true });
      stream.getAudioTracks()[0]?.addEventListener('ended', () => {
        if (recorder?.state === 'recording') {
          failed = true;
          recorder.stop();
        }
      },{ once:true });
      playback.pause();
      recorder.start(1000);
      active = true;
      started = performance.now();
      time.textContent = '00:00';
      timer = setInterval(() => { time.textContent = recordingDuration(performance.now() - started); },250);
      message.textContent = 'Recording the selected audio input.';
    } catch (error) {
      release(stream); stream = null;
      message.textContent = errorMessage(error);
    } finally { pending = false; controls(); }
  };

  stop.onclick = () => {
    if (recorder?.state === 'recording') { recorder.stop(); controls(); }
  };

  save.onclick = () => {
    saved = true;
    controls();
  };

  discard.onclick = () => {
    playback.pause();
    playback.removeAttribute('src');
    playback.load();
    playback.hidden = save.hidden = discard.hidden = true;
    save.removeAttribute('href');
    URL.revokeObjectURL(url);
    url = null;
    saved = true;
    time.textContent = '00:00';
    message.textContent = 'Recording discarded.';
    controls();
  };

  devices.addEventListener('devicechange', () => {
    if (!active && !pending) void enumerate().then(controls).catch(() => {});
  });
  void enumerate().then(controls).catch(() => {});
}
