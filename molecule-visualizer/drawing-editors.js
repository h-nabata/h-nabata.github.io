/* Load each 2D editor once and keep its native document and undo history. */
(function (global) {
  'use strict';

  const MV = global.MoleculeVisualizer;
  const names = { ketcher: 'Ketcher', reshiki: 'ReShiki' };
  let ketcher, reshiki, reshikiAttempts = 0;
  const startedEditors = new Set();

  function getKetcher() {
    if (ketcher) return ketcher;
    ketcher = new Promise((resolve, reject) => {
      const frame = document.getElementById('ketcherFrame');
      const started = Date.now();
      const timer = setInterval(() => {
        const editor = frame.contentWindow?.ketcher;
        if (editor) {
          clearInterval(timer);
          // In the bundled Ketcher, a parse failure can resolve setMolecule
          // after reporting an error inside the iframe. A successful import,
          // even of the same molecule, installs a new native Struct.
          async function setDrawing(data) {
            const before = editor.editor.struct();
            await editor.setMolecule(data);
            if (editor.editor.struct() === before)
              throw Error('Ketcherが図を読み込めませんでした。入力の形式と構造を確認してください。');
          }
          resolve(editor.getKet().then(emptyDrawing => ({
            load: setDrawing,
            snapshot: () => editor.getKet(),
            restore: setDrawing,
            clear: () => setDrawing(emptyDrawing),
            save(format, version = 'v3000') {
              if (format === 'mol') return editor.getMolfile(version);
              if (format === 'rxn') return editor.getRxn(version);
              if (format === 'smiles') return editor.getSmiles();
              return editor.getCDXml();
            },
            async kekuleMol() {
              const struct = await editor.indigo.dearomatize(editor.editor.struct());
              return (await editor.indigo.convert(struct, {outputFormat:'chemical/x-mdl-molfile'})).struct;
            },
            async exportImage(format) {
              return editor.generateImage(await editor.getKet(), { outputFormat: format });
            },
            async inspect(snapshot) {
              const drawing = JSON.parse(snapshot ?? await editor.getKet());
              const nodes = drawing.root.nodes.map(node => drawing[node.$ref] ?? node);
              const molecules = nodes.filter(node => node.type === 'molecule');
              const arrows = nodes.filter(node => node.type === 'arrow');
              return {
                empty: !nodes.length,
                hasAtoms: molecules.some(molecule => molecule.atoms.length),
                molecules: Boolean(molecules.length) && molecules.length === nodes.length,
                reaction: Boolean(arrows.length),
                simpleReaction: arrows.length === 1 && arrows[0].data?.mode === 'open-angle' &&
                  nodes.every(node => ['molecule','arrow','plus'].includes(node.type)),
                mappings: molecules.flatMap(molecule => molecule.atoms.map(atom => atom.mapping).filter(value => value > 0))
              };
            },
            layout: () => editor.layout()
          })).catch(error => {
            ketcher = null;
            throw error;
          }));
        } else if (Date.now() - started > 90000) {
          clearInterval(timer);
          ketcher = null;
          reject(Error('Ketcherを読み込めませんでした。再度開くかページを再読み込みしてください。'));
        }
      }, 60);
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
    let emptyDrawing;
    try {
      await editor.ready;
      emptyDrawing = await editor.save('rsk');
    } catch (error) {
      editor.destroy();
      throw error;
    }
    return {
      load(data, format) {
        // A dative bond (->) is not a separator in reactants>agents>products.
        if (format === 'smiles') {
          const notation = data.trimStart().split(/\s/, 1)[0].replace(/->/g, '');
          if (notation.split('>').length === 3) format = 'rsmi';
        }
        return editor.load(data, format);
      },
      snapshot: () => editor.save('rsk'),
      restore: data => editor.load(data, 'rsk'),
      clear: () => editor.load(emptyDrawing, 'rsk'),
      async save(format) {
        // ReShiki's molecule writer would merge both sides into a disconnected molecule.
        if (format === 'smiles' && (await this.inspect()).reaction) format = 'rsmi';
        return editor.save(format);
      },
      exportImage: format => editor.exportImage(format),
      async inspect(snapshot) {
        const drawing = JSON.parse(snapshot ?? await editor.save('rsk'));
        const decorations = Object.entries(drawing).some(([key, value]) =>
          key !== 'atoms' && key !== 'bonds' && Array.isArray(value) && value.length);
        const arrows = drawing.arrows ?? [];
        const reactions = drawing.reactions ?? [];
        const roles = ['reactants','products','agents'];
        const reaction = reactions[0];
        const annotations = drawing.annotations ?? [];
        const separators = new Set(reaction?.annotations ?? []);
        const expectedSeparators = roles.reduce((sum,role)=>sum+Math.max((reaction?.[role]?.length ?? 0)-1,0),0);
        const standardSeparators = separators.size === annotations.length && annotations.length <= expectedSeparators &&
          annotations.every(item => item.text?.trim() === '+' && separators.has(item.id));
        const separateObjects = Object.entries(drawing).some(([key, value]) =>
          !['atoms','bonds','arrows','reactions','annotations'].includes(key) && Array.isArray(value) && value.length);
        return {
          empty: !drawing.atoms?.length && !drawing.bonds?.length && !decorations,
          hasAtoms: Boolean(drawing.atoms?.length),
          molecules: Boolean(drawing.atoms?.length) && !decorations,
          reaction: Boolean(arrows.length || drawing.reactions?.length),
          simpleReaction: arrows.length === 1 && arrows[0].kind === 'forward' && reactions.length === 1 &&
            !separateObjects && standardSeparators && roles.every(role =>
              (reaction[role] ?? []).every(part => part.coefficient === 1)),
          mappings: (drawing.atoms ?? []).map(atom => atom.map_num).filter(value => value > 0)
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

  MV.DrawingEditors = {
    names,
    hasStarted: kind => startedEditors.has(kind),
    async get(kind) {
      const editor = await get(kind);
      startedEditors.add(kind);
      return editor;
    }
  };
})(window);
