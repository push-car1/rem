// Static inline script. Evidence stays in escaped HTML, never in executable code.
export const behavior = `
'use strict';
const byId = id => document.getElementById(id);
const all = selector => Array.from(document.querySelectorAll(selector));
const theme = byId('theme');
theme.onclick = () => {
  const light = document.documentElement.classList.toggle('sunrise');
  theme.setAttribute('aria-pressed', String(light));
  byId('theme-name').textContent = light ? 'Midnight' : 'Sunrise';
};
const agents = all('.agent');
function selectAgent(active) {
  for (const agent of agents) {
    const current = agent === active;
    agent.setAttribute('aria-pressed', String(current));
    byId(agent.getAttribute('aria-controls')).hidden = !current;
  }
}
agents.forEach((agent, i) => {
  agent.onclick = () => selectAgent(agent);
  agent.onkeydown = event => {
    const next = {ArrowLeft:i-1, ArrowRight:i+1, Home:0, End:agents.length-1}[event.key];
    if (typeof next !== 'number') return;
    event.preventDefault();
    const target = agents[(next + agents.length) % agents.length];
    target.focus();
    selectAgent(target);
  };
});
selectAgent(agents[0]);

const results = byId('results');
if (results) {
  const rows = all('#results tbody tr');
  const source = byId('source');
  const verdict = byId('verdict');
  const query = byId('query');
  function filter() {
    const term = query.value.trim().toLowerCase();
    let count = 0;
    for (const row of rows) {
      const matches = row.dataset.source === source.value &&
        (!verdict.value || row.dataset.verdict === verdict.value) &&
        row.textContent.toLowerCase().includes(term);
      row.hidden = !matches;
      if (matches) count++;
    }
    byId('matches').textContent = count ? count + (count === 1 ? ' check shown' : ' checks shown') : 'No matching checks';
  }
  query.oninput = source.onchange = verdict.onchange = filter;
  byId('clear').onclick = () => {
    query.value = verdict.value = '';
    filter();
    query.focus();
  };
  filter();
}

const expand = byId('expand');
const details = all('#evidence details');
if (expand) {
  expand.onclick = () => {
    const open = details.some(item => !item.open);
    for (const item of details) item.open = open;
  };
  for (const item of details) item.addEventListener('toggle', () => {
    expand.textContent = details.every(d => d.open) ? 'Collapse evidence' : 'Expand evidence';
  });
}
// Print all original receipt rows, irrespective of filters, then restore disclosure state.
let closed;
window.addEventListener('beforeprint', () => {
  closed ??= all('details:not([open])');
  for (const item of closed) item.open = true;
});
window.addEventListener('afterprint', () => {
  for (const item of closed ?? []) item.open = false;
  closed = undefined;
});
byId('print').onclick = () => window.print();

const synth = window.speechSynthesis;
if (synth && window.SpeechSynthesisUtterance) {
  const local = () => synth.getVoices().find(v => v.localService === true && /^en(-|$)/i.test(v.lang));
  const play = byId('read'), pause = byId('pause'), stop = byId('stop');
  let line = null;
  function update() {
    byId('audio').hidden = !line && !local();
    play.hidden = !!line;
    pause.hidden = stop.hidden = !line;
  }
  function finish(current) {
    if (line !== current) return;
    const restore = [pause, stop].includes(document.activeElement);
    line = null;
    update();
    if (restore) play.focus();
  }
  synth.addEventListener('voiceschanged', update);
  update();
  play.onclick = () => {
    const voice = local();
    if (!voice || line) return update();
    const utterance = new SpeechSynthesisUtterance(byId('brief').textContent);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.onend = utterance.onerror = () => finish(utterance);
    line = utterance;
    pause.textContent = 'Pause';
    update();
    pause.focus();
    synth.speak(utterance);
  };
  pause.onclick = () => {
    if (pause.textContent === 'Pause') {
      synth.pause();
      pause.textContent = 'Resume';
    } else {
      synth.resume();
      pause.textContent = 'Pause';
    }
  };
  stop.onclick = () => {
    const current = line;
    synth.cancel();
    if (synth.paused) synth.resume();
    finish(current);
  };
}
`;
