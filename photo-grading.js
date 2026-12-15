function numberedAnswers(lines, questionCount) {
  const answers = new Map();
  const unmatched = [];
  let current;
  for (const { text, confidence } of lines) {
    const line = text.normalize('NFKC').trim();
    const number = line.match(/^(?:\((\d{1,2})\)|(\d{1,2}|[Il|])\s*[.):、])\s*(.*)$/u);
    const withoutPunctuation = !number && line.match(/^(\d{1,2})\s+(.+)$/u);
    const marker = number?.[1] ?? number?.[2] ?? withoutPunctuation?.[1];
    if (marker) {
      const ambiguousNumber = /^[Il|]$/.test(marker);
      const index = ambiguousNumber ? 0 : Number(marker) - 1;
      if (index < 0 || index >= questionCount) {
        unmatched.push(text);
        current = undefined;
        continue;
      }
      current = index;
      const existing = answers.get(index);
      const transcript = number?.[3] ?? withoutPunctuation[2];
      answers.set(index, {
        text: existing ? `${existing.text}\n${transcript}` : transcript,
        uncertain: confidence < 0.85 || Boolean(existing) || ambiguousNumber || Boolean(withoutPunctuation),
      });
    } else if (current !== undefined) {
      const answer = answers.get(current);
      if (!answer.text) {
        answer.text = line;
        answer.uncertain ||= confidence < 0.85;
      } else {
        answer.text += `\n${line}`;
        answer.uncertain = true;
      }
    } else {
      unmatched.push(text);
    }
  }
  return { answers, unmatched };
}

function answerMatches(text, reference, anyOrder = false) {
  const normalize = (value) => value.normalize('NFKC').toLowerCase()
    .replace(/['’‘]/g, '').match(/[\p{L}\p{N}]+/gu)?.join(' ') ?? '';
  const actual = normalize(text);
  return actual === normalize(reference) ||
    (anyOrder && actual === normalize(reference.split('\n').reverse().join('\n')));
}

function createPhotoGrader(byId) {
  const form = byId('photo-form');
  const file = byId('photo-file');
  const button = form.querySelector('button');
  const status = byId('photo-status');
  const report = byId('photo-report');
  const summary = byId('photo-summary');
  const unmatchedText = byId('photo-unmatched');
  const results = byId('photo-results');
  const localPhotoService = ['http:', 'https:'].includes(location.protocol) &&
    ['127.0.0.1', 'localhost'].includes(location.hostname);
  form.hidden = !localPhotoService;
  let questions;
  let pending;

  function showReport(lines) {
    const { answers, unmatched } = numberedAnswers(lines, questions.length);
    unmatchedText.textContent = `未匹配题号的文字：${unmatched.join(' / ')}`;
    unmatchedText.hidden = unmatched.length === 0;
    const states = [];
    const rows = questions.map(([, reference, , options], index) => {
      const answer = answers.get(index);
      const row = document.createElement('li');
      const label = document.createElement('label');
      const input = document.createElement('textarea');
      const grade = document.createElement('p');
      const solution = document.createElement('p');
      const confirm = document.createElement('button');
      label.textContent = '识别文本';
      input.setAttribute('aria-label', `第 ${index + 1} 题识别文本`);
      input.lang = 'en';
      input.spellcheck = false;
      input.rows = 2;
      input.value = answer?.text ?? '';
      label.append(input);
      grade.setAttribute('aria-live', 'polite');
      solution.textContent = `参考：${reference}`;
      confirm.type = 'button';
      confirm.textContent = '确认识别文本';
      confirm.setAttribute('aria-label', `确认第 ${index + 1} 题识别文本`);
      let verified = !answer?.uncertain;
      function update() {
        const state = !input.value.trim() ? '未识别' : !verified ? '待确认'
          : answerMatches(input.value, reference, options?.anyOrder) ? '正确' : '有误';
        states[index] = state;
        grade.textContent = state;
        confirm.hidden = state !== '待确认';
        const count = (value) => states.filter((entry) => entry === value).length;
        summary.textContent = `正确 ${count('正确')} / ${questions.length} · 有误 ${count('有误')} · 待确认 ${count('待确认')} · 未识别 ${count('未识别')}`;
      }
      input.addEventListener('input', () => {
        verified = !answer?.uncertain || input.value.trim() !== answer.text.trim();
        update();
      });
      confirm.addEventListener('click', () => {
        verified = true;
        update();
        input.focus();
      });
      row.append(label, grade, confirm, solution);
      update();
      return row;
    });
    results.replaceChildren(...rows);
    report.hidden = false;
  }

  file.addEventListener('change', () => {
    pending?.abort();
    pending = undefined;
    button.disabled = !localPhotoService;
    if (localPhotoService) status.textContent = '';
    report.hidden = true;
    results.replaceChildren();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const photo = file.files[0];
    if (!photo || pending || !localPhotoService) return;
    if (photo.size > 10 * 1024 * 1024) {
      status.textContent = '照片超过 10 MB，请缩小后重试。';
      return;
    }
    const controller = new AbortController();
    pending = controller;
    button.disabled = true;
    report.hidden = true;
    status.textContent = '正在本机识别，首次使用需要下载识别模型。';
    const body = new FormData();
    body.append('photo', photo);
    try {
      const response = await fetch('/api/read-photo', {
        method: 'POST',
        headers: { 'X-Dictation-Photo': '1' },
        body,
        signal: controller.signal,
      });
      if (!response.headers.get('content-type')?.includes('application/json')) {
        throw new Error('批改服务没有返回识别结果，请重新启动本机服务后重试。');
      }
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      if (controller.signal.aborted) return;
      showReport(data.lines);
      status.textContent = data.lines.length
        ? '识别完成。请检查题号和识别文本。'
        : '没有识别到文字。请重新拍摄，也可以在下方手动输入。';
    } catch (error) {
      if (!controller.signal.aborted) {
        status.textContent = error instanceof TypeError ? '无法连接本机批改服务，请启动后重试。' : error.message;
      }
    } finally {
      if (pending === controller) {
        pending = undefined;
        button.disabled = false;
      }
    }
  });

  return (selectedQuestions) => {
    pending?.abort();
    pending = undefined;
    questions = selectedQuestions;
    form.reset();
    report.hidden = true;
    results.replaceChildren();
    button.disabled = !localPhotoService;
    file.disabled = button.disabled;
    status.textContent = button.disabled ? '照片批改需要先启动本机服务，再打开 http://127.0.0.1:8765/。' : '';
  };
}
