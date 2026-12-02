/* Load each 2D editor once and keep its native document and undo history. */
(function (global) {
  'use strict';

  const MV = global.MoleculeVisualizer;
  const names = { ketcher: 'Ketcher', reshiki: 'ReShiki' };
  let ketcher, reshiki, reshikiAttempts = 0;

  function getKetcher() {
    if (ketcher) return ketcher;
    ketcher = new Promise((resolve, reject) => {
      const frame = document.getElementById('ketcherFrame');
      const started = Date.now();
      const timer = setInterval(() => {
        const editor = frame.contentWindow?.ketcher;
        if (editor) {
          clearInterval(timer);
          resolve({
            load: data => editor.setMolecule(data),
            save(format, version = 'v3000') {
              if (format === 'mol') return editor.getMolfile(version);
              if (format === 'smiles') return editor.getSmiles();
              return editor.getCDXml();
            },
            async exportImage(format) {
              return editor.generateImage(await editor.getKet(), { outputFormat: format });
            },
            async inspect() {
              const drawing = JSON.parse(await editor.getKet());
              const nodes = drawing.root.nodes;
              return { empty: !nodes.length, molecules: nodes.every(node => drawing[node.$ref]?.type === 'molecule') };
            },
            layout: () => editor.layout()
          });
        } else if (Date.now() - started > 90000) {
          clearInterval(timer);
          ketcher = null;
          reject(Error('Ketcherを読み込めませんでした。再度開くかページを再読み込みしてください。'));
        }
      }, 200);
      frame.src = './vendor/ketcher/index.html';
    });
    return ketcher;
  }

  async function loadReShiki() {
    const attempt = reshikiAttempts++;
    // Browsers can cache a rejected dynamic import until the page is reloaded.
    const moduleUrl = './vendor/reshiki/src/embed.js' + (attempt ? `?retry=${attempt}` : '');
    const { embed } = await import(moduleUrl);
    const editor = embed(document.getElementById('reshikiEditorMount'), {
      cjkFont: false,
      title: 'ReShiki 分子構造描画エディタ',
      timeout: 45000
    });
    try {
      await editor.ready;
    } catch (error) {
      editor.destroy();
      throw error;
    }
    return {
      load: (data, format) => editor.load(data, format),
      save: format => editor.save(format),
      exportImage: format => editor.exportImage(format),
      async inspect() {
        const drawing = JSON.parse(await editor.save('rsk'));
        const decorations = Object.entries(drawing).some(([key, value]) =>
          key !== 'atoms' && key !== 'bonds' && Array.isArray(value) && value.length);
        return {
          empty: !drawing.atoms?.length && !drawing.bonds?.length && !decorations,
          molecules: Boolean(drawing.atoms?.length) && !decorations
        };
      }
    };
  }

  function get(kind) {
    if (kind === 'ketcher') return getKetcher();
    reshiki ??= loadReShiki().catch(error => {
      reshiki = null;
      throw Error('ReShikiを起動できませんでした。配布ファイル、WebGPUまたはWebGL2の設定を確認してください。', { cause: error });
    });
    return reshiki;
  }

  MV.DrawingEditors = { names, get };
})(window);
