function parseLesson(text) {
  const han = /\p{Script=Han}/u;
  const latin = /\p{Script=Latin}/u;
  const lines = text.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  const rows = lines.map((line) =>
    [...line.matchAll(/(?:^|\s)(\d{1,3})\s*[.．、)]\s*(.+?)(?=\s+\d{1,3}\s*[.．、)]|$)/gu)]
      .map(([, number, item]) => [Number(number), item.trim()]));
  const numbered = rows.flat();
  const entries = numbered.length
    ? numbered.sort(([a], [b]) => a - b).map(([, item]) => item)
    : lines;
  const questions = [];
  const firstNumberedRow = rows.findIndex((row) => row.length);
  let skipped = firstNumberedRow < 0 ? 0
    : rows.slice(firstNumberedRow + 1).filter((row) => row.length === 0).length;
  for (const entry of entries) {
    if (/^(?:unit\s*\d+\s*)?(?:第.{1,5}次)?(?:英语)?(?:听写|默写)(?:内容|练习)?\s*$/iu.test(entry) ||
        /^unit\s*\d+\s*$/iu.test(entry)) continue;
    const split = entry.search(han.test(entry[0]) ? latin : han);
    if (split > 0) {
      const clean = (part) => part.trim().replace(/^(?:[|:\t：]+\s*)|(?:\s*[|:\t：]+)$/gu, '')
        .replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, '');
      const parts = [clean(entry.slice(0, split)), clean(entry.slice(split))];
      const [chinese, english] = han.test(entry[0]) ? parts : parts.reverse();
      const plural = chinese.match(/^(.*?)\s*→?\s*复数[:：]\s*([a-z]+)$/iu);
      if (plural) questions.push([`${plural[1].trim()}（单数和复数）`, `${english} → ${plural[2]}`]);
      else if (latin.test(english)) questions.push([chinese, english]);
      else skipped += 1;
    } else if (han.test(entry) || latin.test(entry)) {
      questions.push([entry, '', entry, { lang: han.test(entry) ? 'zh-CN' : 'en-US' }]);
    } else {
      skipped += 1;
    }
  }
  return { questions, skipped };
}

const pdfBase = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/';
const ocrBase = 'https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/';

async function extractLesson(file, status) {
  if (file.size > 20 * 1024 * 1024) throw new Error('文件超过 20 MB，请拆分或压缩后重试。');
  if (/\.txt$/iu.test(file.name)) {
    const bytes = await file.arrayBuffer();
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (error) {
      throw new Error('无法读取文本。请将 TXT 另存为 UTF-8 后重试。', { cause: error });
    }
  }

  let worker;
  async function recognize(image) {
    if (!worker) {
      status('正在加载中英文识别模型…');
      if (!globalThis.Tesseract) {
        await new Promise((resolve, reject) => {
          const script = document.createElement('script');
          script.src = `${ocrBase}tesseract.min.js`;
          script.onload = resolve;
          script.onerror = () => {
            script.remove();
            reject(new Error('无法加载识别程序，请检查网络后重试。'));
          };
          document.head.append(script);
        });
      }
      worker = await Tesseract.createWorker(['chi_sim', 'eng'], 1, {
        workerPath: `${ocrBase}worker.min.js`,
      });
    }
    status('正在识别图片里的中英文…');
    return (await worker.recognize(image)).data.text;
  }

  try {
    if (/\.(?:png|jpe?g|webp)$/iu.test(file.name)) return await recognize(file);
    if (!/\.pdf$/iu.test(file.name)) throw new Error('请选择 JPG、PNG、WebP、PDF 或 UTF-8 TXT。');
    const pdfjs = await import(`${pdfBase}build/pdf.min.mjs`);
    pdfjs.GlobalWorkerOptions.workerSrc = `${pdfBase}build/pdf.worker.min.mjs`;
    const task = pdfjs.getDocument({
      data: await file.arrayBuffer(),
      cMapUrl: `${pdfBase}cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${pdfBase}standard_fonts/`,
      isEvalSupported: false,
    });
    try {
      const pdf = await task.promise;
      if (pdf.numPages > 10) throw new Error('PDF 超过 10 页，请拆分后重试。');
      const pages = [];
      for (let i = 1; i <= pdf.numPages; i += 1) {
        status(`正在读取 PDF 第 ${i} / ${pdf.numPages} 页…`);
        const page = await pdf.getPage(i);
        const { items } = await page.getTextContent();
        const text = items.map((item) => item.str === undefined ? '' : item.str + (item.hasEOL ? '\n' : '')).join('');
        if (/[\p{L}\p{N}]/u.test(text)) {
          pages.push(text);
        } else {
          const size = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({ scale: 2200 / Math.max(size.width, size.height) });
          const canvas = document.createElement('canvas');
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
          pages.push(await recognize(canvas));
        }
        page.cleanup();
      }
      return pages.join('\n');
    } finally {
      await task.destroy();
    }
  } finally {
    if (worker) await worker.terminate();
  }
}
