(function (global) {
  'use strict';
  const MV = global.MoleculeVisualizer;

  function molecule(key, id, name) {
    return {key, id, name, database: 'PubChem', format: 'sdf', file: `pubchem-${id}.sdf`,
      url: `https://pubchem.ncbi.nlm.nih.gov/compound/${id}#section=3D-Conformer`};
  }
  function crystal(key, id, name) {
    return {key, id, name, database: 'COD', format: 'cif', file: `cod-${id}.cif`,
      url: `https://cod.psdi.ac.uk/${id}.cif`};
  }

  const molecules = [
    molecule('caffeine', '2519', 'カフェイン'),
    molecule('aspirin', '2244', 'アセチルサリチル酸'),
    molecule('alanine', '5950', 'L-アラニン'),
    molecule('glucose', '5793', 'D-グルコース'),
    molecule('cyclohexane', '8078', 'シクロヘキサン'),
    molecule('dimethyl-sulfoxide', '679', 'ジメチルスルホキシド')
  ];
  const crystals = [
    crystal('halite', '9003308', '岩塩型 NaCl'),
    crystal('silicon', '9011998', 'Si（ダイヤモンド型）'),
    crystal('iron', '9008536', 'α-Fe（体心立方）'),
    crystal('copper', '9008468', 'Cu（面心立方）'),
    crystal('quartz', '9000775', 'α-石英（SiO₂）'),
    crystal('rutile', '9004141', 'ルチル（TiO₂）'),
    crystal('benzene-crystal', '2100348', 'ベンゼン分子結晶')
  ];

  function parse(entry, text) {
    const structure = MV.Formats.parse(text, entry.format, {filename: entry.file});
    structure.metadata.title = entry.name;
    structure.metadata.sampleSource = {database: entry.database, id: entry.id, url: entry.url};
    return structure;
  }

  function init() {
    const menu = document.getElementById('workspaceFileMenu');
    const select = document.getElementById('databaseSample');
    const button = document.getElementById('loadDatabaseSample');
    const source = document.getElementById('databaseSampleSource');
    const status = document.getElementById('databaseSampleStatus');
    const app = MV.App;

    for (const [label, entries] of [['分子（PubChem3D）', molecules], ['結晶（COD）', crystals]]) {
      const group = document.createElement('optgroup');
      group.label = label;
      for (const entry of entries) {
        const option = document.createElement('option');
        option.value = entry.key;
        option.textContent = entry.name;
        group.append(option);
      }
      select.append(group);
    }

    const activeSample = () => [...molecules, ...crystals].find(entry => entry.key === select.value);
    function syncSource() {
      const entry = activeSample();
      source.href = entry.url;
      source.textContent = entry.database === 'PubChem' ? `PubChem CID ${entry.id}` : `COD ${entry.id}`;
      status.textContent = '';
    }
    select.addEventListener('change', syncSource);
    syncSource();

    button.addEventListener('click', async () => {
      const entry = activeSample();
      if (app.hasCoordinateDraft()) {
        status.textContent = '編集中の座標を適用するか、現在の構造を再表示してから読み込んでください。';
        return;
      }
      const busy = () => MV.EngineUI?.isBusy() || MV.AFIRUI?.isBusy();
      if (busy()) {
        status.textContent = '計算が終わってから構造例を読み込んでください。';
        return;
      }

      const current = () => MV.IO.stateToProjectText(app.getState());
      const before = current();
      button.disabled = select.disabled = true;
      status.textContent = '構造例を読み込んでいます。';
      try {
        // The deployment serves these fixed files. No user data is sent to a database.
        const response = await fetch(`./examples/database/${entry.file}`);
        if (!response.ok) throw Error('構造例のファイルを読み込めませんでした。');
        const next = parse(entry, await response.text());
        if (app.hasCoordinateDraft() || busy() || current() !== before) {
          throw Error('読み込み中に構造または計算の状態が変わりました。もう一度選んでください。');
        }
        app.change('database sample', previous => {
          next.viewSettings = previous.viewSettings;
          return next;
        }, true);
        app.setStatus(`${entry.name}を読み込みました（${next.atoms.length}原子）。`);
        status.textContent = '';
        if (menu.open) {
          const moveFocus = menu.contains(document.activeElement);
          menu.open = false;
          if (moveFocus || document.activeElement === document.body) menu.querySelector('summary').focus({preventScroll: true});
        }
      } catch (error) {
        status.textContent = error.message;
        app.setStatus(error.message, true);
      } finally {
        button.disabled = select.disabled = false;
      }
    });
  }

  MV.SampleCatalog = {molecules, crystals, parse};
  if (global.document) document.addEventListener('DOMContentLoaded', init);
})(window);
