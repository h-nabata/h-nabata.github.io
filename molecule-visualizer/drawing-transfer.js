/* Compare the chemical and drawing data carried across the two editors. */
(function (global) {
  'use strict';

  const MV = global.MoleculeVisualizer;
  const { IO } = MV;
  const rxnRoles = ['reactant', 'product', 'agent'];
  const molHeader = '\n  Molecule Studio      2D\n\n  0  0  0     0  0            999 V3000\n';

  function parseCDXML(source) {
    const xml = new DOMParser().parseFromString(source, 'application/xml');
    if (xml.documentElement.tagName !== 'CDXML' || xml.querySelector('parsererror')) throw Error('CDXMLの書式を確認してください。');
    return xml;
  }

  function serializeCDXML(xml) {
    // Pass the document element without the external DTD.
    return new XMLSerializer().serializeToString(xml.documentElement);
  }

  function reactionRecords(source) {
    const lines = source.replace(/\r\n?/g, '\n').split('\n');
    if (!/^\$RXN(?:\s+V3000)?\s*$/.test(lines[0])) throw Error('反応ファイルの書式を確認してください。');
    const records = [];
    let counts;
    if (lines[0].includes('V3000')) {
      counts = lines.find(line => /^M\s+V30 COUNTS /.test(line))?.trim().split(/\s+/).slice(3).map(Number);
      let role, block;
      for (const line of lines.slice(4)) {
        const command = line.match(/^M\s+V30\s+(BEGIN|END)\s+(REACTANT|PRODUCT|AGENT|CTAB)\s*$/);
        if (command?.[2] === 'CTAB') {
          if (command[1] === 'BEGIN') block = [line];
          else if (block && role) {
            records.push({ role, mol: molHeader + [...block, line, 'M  END', ''].join('\n') });
            block = null;
          }
        } else if (block) block.push(line);
        else if (command) role = command[1] === 'BEGIN' ? command[2].toLowerCase() : null;
      }
    } else {
      const line = lines[4] ?? '';
      counts = [0,3,6].map(index => Number(line.slice(index,index+3)));
      const blocks = lines.slice(5).join('\n').split(/^\$MOL[ \t]*\n/m).slice(1);
      const roles = rxnRoles.flatMap((role,index) => Array.from({length:Math.max(counts[index] || 0,0)}, () => role));
      blocks.forEach((mol,index) => records.push({role:roles[index],mol}));
    }
    if (!counts || [counts[0],counts[1]].some(count => !Number.isSafeInteger(count) || count < 1) ||
        rxnRoles.some((role,index) => records.filter(record => record.role === role).length !== (counts[index] ?? 0)) ||
        records.some(record => !rxnRoles.includes(record.role))) {
      throw Error('反応物・生成物・試薬を読み分けられませんでした。');
    }
    return records;
  }

  const sorted = items => [...items].sort().join('\n');
  const chemicalLabel = atom => [atom.element, atom.charge, Number(atom.mol?.props?.MASS || 0),
    Number(atom.mol?.props?.RAD || 0)].join(':');
  const atomLabel = atom => `${chemicalLabel(atom)}:${Number(atom.mol?.map || 0)}`;

  function checkMappings(states, expected) {
    const actual = states.flatMap(state => state.atoms.map(atom => atom.mol?.map).filter(value => value > 0));
    if (sorted(actual) !== sorted(expected)) {
      throw Error('書き出すと原子マッピングが変わるため、元の描画を保持しました。');
    }
  }

  async function checkedMolecule(editor, info) {
    if (info.reaction) throw Error('反応式からは、3Dにする分子を単独の図として用意してください。');
    const mol = await editor.save('mol');
    const state = IO.parseMolToState(mol);
    checkMappings([state], info.mappings);
    if (!state.atoms.length) throw Error('図に分子がありません。');
    return { mol, state };
  }

  function textFigure(xml) {
    const unsupported = [...xml.querySelectorAll('page arrow, page graphic, page objecttag, page embeddedobject, page table')]
      .some(node => !node.matches('fragment > graphic[GraphicType="Symbol"][SymbolType="Absolute"]'));
    if (unsupported) throw Error('この図形を両エディタで保てないため、元の描画を保持しました。');
    const labels = [...xml.querySelectorAll('page t')].filter(node => !node.closest('n')).map(node => {
      // CDXML writers indent the text runs differently; whitespace inside a run is part of the label.
      const runs = node.querySelectorAll('s');
      return runs.length ? [...runs].map(run => run.textContent).join('') : node.textContent;
    });
    return JSON.stringify(labels.sort());
  }

  async function prepare(editor, info, format = null) {
    if (info.empty) throw Error('図を描画するか読み込んでください。');
    if (!format) {
      if (info.simpleReaction) format = 'rxn';
      else if (info.reaction) throw Error('この反応式の矢印や注釈を移せないため、元の描画を保持しました。');
      else if (info.molecules) format = 'mol';
      else if (info.mappings.length) throw Error('注釈と原子マッピングを同時に移せないため、元の描画を保持しました。');
      else format = 'cdxml';
    }
    if (format === 'rxn') {
      if (!info.simpleReaction) throw Error('変換後に反応式の情報を確認できませんでした。');
      const data = await editor.save('rxn');
      const records = reactionRecords(data).map(record => ({ ...record, state: IO.parseMolToState(record.mol) }));
      checkMappings(records.map(record => record.state), info.mappings);
      return {data,format,records,text:''};
    }
    if (format === 'mol' && !info.molecules) throw Error('切り替え先で分子構造を確認できませんでした。');
    const record = info.hasAtoms ? { role:'molecule', ...await checkedMolecule(editor,info) } : null;
    if (format === 'mol') return {data:record.mol,format,records:[record],text:''};

    const xml = parseCDXML(await editor.save('cdxml'));
    return {data:serializeCDXML(xml),format,records:record?[record]:[],text:textFigure(xml)};
  }

  function recordMetadata(state) {
    const atoms = new Map(state.atoms.map(atom => [atom.id,atomLabel(atom)]));
    const stereoGroups = (state.metadata.stereoGroups ?? []).filter(group => !group.type.endsWith('STEABS'))
      .map(group => [group.type.replace(/\d+$/,''), group.atomIds.map(id => atoms.get(id)).sort()].join(':'));
    const depth = state.atoms.some(atom => Math.abs(atom.z-state.atoms[0].z) > .001);
    return JSON.stringify([[...atoms.values()].sort(),state.bonds.length,stereoGroups.sort(),depth]);
  }

  function legacyBabelMol(state) {
    return IO.stateToMolText({...state,metadata:{...state.metadata,stereoGroups:[]}},'V2000');
  }

  function molForIdentification({mol,state}) {
    // Normalize the two CTAB versions for the pinned Open Babel. It only reads
    // mappings from V2000, so mapped structures require that representation.
    // Relative stereo groups are checked separately.
    try {
      return legacyBabelMol(state);
    } catch (error) {
      if (state.atoms.some(atom => atom.mol?.map)) throw error;
      return mol;
    }
  }

  function molFor3D({mol,state}) {
    // The V3000 reader in this Open Babel mishandles aromatic bond type 4.
    // 3D generation can restore maps independently, including V3000-only values.
    const atoms = state.atoms.map(atom=>atom.mol?.map>999 ? {...atom,mol:{...atom.mol,map:0}} : atom);
    try {
      return legacyBabelMol({...state,atoms});
    } catch (error) {
      if (state.bonds.some(bond=>bond.order===4)) throw Error('この芳香族構造を3D生成用の形式に変換できませんでした。');
      return mol;
    }
  }

  async function equivalent(source, target, identify) {
    if (source.text !== target.text || source.records.length !== target.records.length) return false;
    if (!source.records.length) return true;
    const records = [...source.records,...target.records];
    const identities = await identify(records.map(molForIdentification));
    if (!Array.isArray(identities) || identities.length !== records.length || identities.some(value => !value)) return false;
    const signatures = records.map(({role,state},index)=>JSON.stringify([role,identities[index],recordMetadata(state)]));
    return sorted(signatures.slice(0,source.records.length)) === sorted(signatures.slice(source.records.length));
  }

  function bondsAmong(atoms, bonds) {
    const order = new Map(atoms.map((atom,index)=>[atom.id,index]));
    return new Map(bonds.filter(bond=>order.has(bond.atom1)&&order.has(bond.atom2)).map(bond=>[
      [order.get(bond.atom1),order.get(bond.atom2)].sort((a,b)=>a-b).join(':'), bond
    ]));
  }

  function preservesBonds(source, target, reference) {
    const expected = bondsAmong(source.atoms, source.bonds);
    const generated = bondsAmong(reference, target.bonds);
    return expected.size === generated.size && [...expected].every(([pair,bond])=>{
      const next = generated.get(pair);
      if (!next || next.type !== bond.type) return false;
      if (bond.order === next.order) return true;
      const [lower,higher] = [bond.order,next.order].sort((a,b)=>a-b);
      // An aromatic order may be serialized as alternating single and double bonds.
      return higher === 4 && (lower === 1 || lower === 2);
    });
  }

  function keep3DMetadata(source, target) {
    const n = source.atoms.length;
    const reference = target.atoms.slice(0,n);
    if (reference.length !== n || source.atoms.some((atom,index)=>chemicalLabel(atom) !== chemicalLabel(reference[index])) ||
        target.atoms.slice(n).some(atom=>chemicalLabel(atom) !== 'H:0:0:0') || !preservesBonds(source,target,reference)) {
      throw Error('3D生成後に元の原子や結合を確認できないため、構造を適用しませんでした。');
    }
    const groups = source.metadata.stereoGroups ?? [];
    if (!groups.length && !source.atoms.some(atom => atom.mol?.map)) return;
    const targetIds = new Map();
    source.atoms.forEach((atom,index)=>{
      const next = reference[index];
      next.mol.map = atom.mol?.map ?? 0;
      targetIds.set(atom.id,next.id);
    });
    target.metadata.stereoGroups = groups.map(group=>({...group,atomIds:group.atomIds.map(id=>targetIds.get(id))}));
    if (groups.length || reference.some(atom=>atom.mol.map>999)) target.metadata.molVersion='V3000';
  }

  MV.DrawingTransfer = {parseCDXML,serializeCDXML,checkedMolecule,prepare,equivalent,molFor3D,keep3DMetadata};
})(window);
