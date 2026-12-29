// The test window's page. It can reach the engine only through window.engine, which the preload script provides.
const $ = (id) => document.getElementById(id);
const say = (text) => ($('message').textContent = text);

function show(state) {
  $('phase').textContent = state.phase;
  $('pid').textContent = state.pid === null || state.pid === undefined ? 'none' : String(state.pid);
  $('device').textContent = state.device ?? state.deviceProblem ?? '…';
  $('file').textContent = state.file ?? 'none';
  $('restarts').textContent = String(state.restarts ?? 0);
  $('outage').textContent = state.lastOutageMs === null || state.lastOutageMs === undefined ? 'none' : `${state.lastOutageMs} ms`;
  say(state.message ?? '');
}

async function press(action) {
  try {
    await action();
    say('');
  } catch (error) {
    say(error.message);
  }
}

$('play').addEventListener('click', () => press(window.engine.play));
$('stop').addEventListener('click', () => press(window.engine.stop));

window.engine.onState(show);
window.engine.onMeter((meter) => {
  $('left').textContent = meter.peakDb[0].toFixed(1);
  $('right').textContent = meter.peakDb[1].toFixed(1);
});

setInterval(async () => {
  try {
    const position = await window.engine.position();
    if (!position) return;
    $('position').textContent = position.seconds.toFixed(2);
    $('playing').textContent = position.playing ? 'playing' : 'stopped';
  } catch {
    $('playing').textContent = 'stopped'; // the engine is away: the state line says so
  }
}, 100);

window.engine.getState().then(show, (error) => say(error.message));
