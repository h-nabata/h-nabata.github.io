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

  // ReShiki and Open Babel can write four or more digits into the V2000
  // map field, shifting INVRET/EXACHG. Accept this extension only when backed by
  // native document map numbers. Never pass the malformed file to another reader.
  function normalizedMol(mol, mappings) {
    if (!mappings.some(value => value > 999)) return mol;
    const rows = mol.replace(/\r\n?/g,'\n').split('\n');
    if (!rows[3]?.includes('V2000')) return mol;
    const count = Number(rows[3].slice(0,3));
    const allowed = new Set(mappings), expanded = new Map();
    for (let i=0; i<count; i++) {
      const row = rows[4+i] || '';
      const match = row.slice(60).match(/^([1-9]\d{3,5})([ \d-]{6})$/);
      if (!match || !allowed.has(Number(match[1]))) continue;
      expanded.set(i,Number(match[1]));
      rows[4+i] = row.slice(0,60) + '  0' + match[2];
    }
    if (!expanded.size) return mol;
    const state = IO.parseMolToState(rows.join('\n'));
    for (const [i,map] of expanded) state.atoms[i].mol.map = map;
    checkMappings([state],mappings);
    return IO.stateToMolV3000Text(state);
  }

  const smilesMaps = notation => [...notation.matchAll(/:(\d+)\]/g)].map(match=>Number(match[1])).filter(n=>n>0);

  // The bundled parsers may silently accept only the first token, or
  // complete an unfinished branch/bond. Guard those cases before replacing
  // either document. The selected chemistry engine still parses the SMILES.
  function checkSmiles(text, editor = null) {
    if (!text) throw Error('SMILESを入力してください。');
    if (/[\r\n\u2028\u2029]/.test(text)) throw Error('SMILESを1行だけ入力してください。');
    let notation = text;
    const separator = text.search(/\s/);
    if (separator >= 0 && /^\s+\|.*\|$/.test(text.slice(separator))) {
      if (editor !== 'ketcher') throw Error('拡張SMILESの情報を保持するにはKetcherで描画してください。');
      notation = text.slice(0,separator);
    }
    if (/\s|\|/.test(notation))
      throw Error('SMILESの途中に空白や追加情報があります。分子名を除き、複数の成分はピリオドで区切ってください。');
    // Leave isotopes, charges, atom maps and chiral classes inside brackets alone.
    const skeleton = notation.replace(/\[[^\[\]]+\]/g,'A');
    if (/[\[\]]/.test(skeleton)) throw Error('SMILESの角括弧を確認してください。');
    let depth = 0;
    for (const char of skeleton) {
      if (char === '(') depth++;
      if (char === ')' && --depth < 0) break;
    }
    if (depth || /\(\)/.test(skeleton)) throw Error('SMILESの枝を示す丸括弧を確認してください。');
    // Protect dative arrows when checking incomplete bonds at reaction separators.
    const bonds = skeleton.replace(/->|<-/g,'~');
    if (/(?:^|[.>])\.|[.\-=#:~$/\\](?:$|[.)>])/.test(bonds))
      throw Error('SMILESに結合先のない記号があります。結合と成分の区切りを確認してください。');
    return notation;
  }

  async function loadSmiles(editor, text, kind) {
    const notation = checkSmiles(text,kind);
    const result = await editor.load(text,'smiles');
    const maps = smilesMaps(notation);
    if (maps.length && sorted((await editor.inspect()).mappings) !== sorted(maps))
      throw Error('原子マッピングが失われるため読み込みを中止しました。元の描画を保持しました。');
    // ReShiki can fold explicitly drawn H atoms into implicit hydrogens.
    // Let the user keep their previous drawing instead of silently deleting them.
    const explicitH = value => (value.match(/\[H(?::\d+)?\]/g) || []).length;
    if (kind === 'reshiki' && explicitH(notation) && explicitH(await editor.save('smiles')) < explicitH(notation))
      throw Error('明示した水素原子が省略されるため、元の描画を保持しました。KetcherでSMILESを描画してください。');
    return result;
  }

  function parseGeneratedMol(mol, smiles) {
    if (!smiles) return IO.parseMolToState(mol);
    const notation = smiles.trim().split(/\s+/,1)[0];
    const mappings = smilesMaps(notation);
    const state = IO.parseMolToState(normalizedMol(mol,mappings));
    checkMappings([state],mappings);
    return state;
  }

  // Indigo uses a data S-group for an aromatic nitrogen carrying one implicit H.
  // Resolve its Kekulé form in a detached structure. Import only the aromatic
  // bond orders, retaining the original atom order, coordinates and stereo flags.
  async function resolveAromaticNH(editor, mol, mappings) {
    if (!editor.kekuleMol || !mol.includes('MRV_IMPLICIT_H')) return mol;
    const error = () => Error('芳香族窒素の水素数を確認できません。単結合・二重結合を明示してください。');
    const text = mol.replace(/\r\n?/g,'\n').replace(/-\nM  V30 /g,'');
    const block = text.match(/^M  V30 BEGIN SGROUP\n([\s\S]+?)^M  V30 END SGROUP\n/m);
    if (!block) throw error();
    const entries = block[1].trimEnd().split('\n');
    const indices = new Set();
    for (const entry of entries) {
      const match = entry.match(/^M  V30 \d+ DAT \d+ ATOMS=\(1 (\d+)\) FIELDNAME=MRV_IMPLICIT_H (?:FIELDDISP="[^"]*" )?FIELDDATA="IMPL_H1"$/);
      if (!match) throw error();
      indices.add(Number(match[1]));
    }
    const counts = text.match(/^(M  V30 COUNTS \d+ \d+ )(\d+) /m);
    if (indices.size !== entries.length || Number(counts?.[2]) !== entries.length) throw error();
    const source = IO.parseMolToState(text.replace(block[0],'').replace(counts[0],counts[1]+'0 '));
    const alternate = IO.parseMolToState(normalizedMol(await editor.kekuleMol(),mappings));
    if (source.atoms.length !== alternate.atoms.length ||
        source.atoms.some((atom,i) => atomLabel(atom) !== atomLabel(alternate.atoms[i])) ||
        source.bonds.length !== alternate.bonds.length) throw error();
    const converted = bondsAmong(alternate.atoms,alternate.bonds);
    for (const [pair,bond] of bondsAmong(source.atoms,source.bonds)) {
      const other = converted.get(pair);
      if (!other || bond.type !== other.type) throw error();
      if (bond.order === 4 && [1,2].includes(other.order)) bond.order = other.order;
      else if (bond.order !== other.order) throw error();
    }
    for (const index of indices) {
      const atom = source.atoms.find(atom => atom.mol.index === index);
      if (atom?.element !== 'N' || atom.charge || atom.mol.props.RAD) throw error();
      const adjacent = source.bonds.filter(bond => bond.atom1===atom.id || bond.atom2===atom.id);
      if (adjacent.length !== 2 || adjacent.some(bond => bond.order !== 1)) throw error();
    }
    return IO.stateToMolV3000Text(source);
  }

  async function checkedMolecule(editor, info, exportedMol) {
    if (info.reaction) throw Error('反応式からは、3Dにする分子を単独の図として用意してください。');
    const raw = normalizedMol(exportedMol ?? await editor.save('mol'), info.mappings);
    const mol = await resolveAromaticNH(editor, raw, info.mappings);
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
    const autoFormat = !format;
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
    // ReShiki's MOL importer removes ordinary explicit hydrogens. CDXML
    // preserves the drawn H atoms, but does not carry atom mapping numbers.
    if (autoFormat && format==='mol' && editor.kekuleMol && !info.mappings.length &&
        record.state.atoms.some(atom => atom.element==='H' && !atom.mol?.props?.MASS)) format='cdxml';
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

  function compactMaps(state) {
    const labels = [...new Set(state.atoms.map(a=>a.mol?.map).filter(n=>n>0))].sort((a,b)=>a-b);
    return labels.at(-1)>999 ? labels : null;
  }

  function molForIdentification({mol,state}) {
    // Normalize the two CTAB versions for the pinned Open Babel. It only reads
    // mappings from V2000, so mapped structures require that representation.
    // Relative stereo groups are checked separately.
    try {
      // The original map numbers remain in recordMetadata and the transfer
      // file. Use compact labels for this V2000 comparison alone.
      const labels = compactMaps(state);
      if (labels) {
        const rank = new Map(labels.map((label,i)=>[label,i+1]));
        const atoms = state.atoms.map(a=>a.mol?.map ? {...a,mol:{...a.mol,map:rank.get(a.mol.map)}} : a);
        return legacyBabelMol({...state,atoms});
      }
      return legacyBabelMol(state);
    } catch (error) {
      if (state.atoms.some(atom => atom.mol?.map)) throw error;
      return mol;
    }
  }

  async function mappedSmiles(drawing, identify) {
    const state = drawing.state;
    const labels = compactMaps(state);
    const expected = state.atoms.map(atom=>atom.mol?.map).filter(n=>n>0);
    const error = () => Error('原子マッピングをSMILESに保持できません。MOL V3000で保存してください。');
    if (state.metadata.stereoGroups?.some(group=>!group.type.endsWith('STEABS'))) {
      throw Error('相対立体配置やラセミ体の指定を保つにはMOL V3000で保存してください。');
    }
    const result = await identify([molForIdentification(drawing)]);
    if (!Array.isArray(result) || result.length!==1 || typeof result[0]!=='string' ||
        !result[0] || /[>\s]/.test(result[0])) throw error();
    const actual = [];
    const smiles = result[0].replace(/:(\d+)\]/g, (_,number) => {
      const map = labels ? labels[Number(number)-1] : Number(number);
      if (!map) throw error();
      actual.push(map);
      return ':'+map+']';
    });
    if (sorted(actual)!==sorted(expected)) throw error();
    return smiles;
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

  const difference = (a,b) => [a.x-b.x,a.y-b.y,a.z-b.z];
  const cross = (a,b) => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
  const dot = (a,b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];

  function handedness(vectors) {
    const last = vectors[3] || [0,0,0];
    const [u,v,w] = vectors.slice(0,3).map(p=>p.map((x,i)=>x-last[i]));
    return dot(cross(u,v),w)/(Math.hypot(...u)*Math.hypot(...v)*Math.hypot(...w));
  }

  function alkeneSide(a,b,c,d) {
    const axis = difference(c,b);
    const u = cross(axis,difference(a,b)), v = cross(axis,difference(d,c));
    return dot(u,v)/(Math.hypot(...u)*Math.hypot(...v));
  }

  function check3DStereo(source, reference) {
    const index = new Map(source.atoms.map((atom,i)=>[atom.id,i]));
    const neighbors = source.atoms.map(()=>[]);
    for (const bond of source.bonds) {
      const i = index.get(bond.atom1), j = index.get(bond.atom2);
      const cfg = Number(bond.mol?.props?.CFG);
      const wedge = bond.order===1 && (cfg===1 || cfg===3) ? (cfg===1 ? 1 : -1) : 0;
      // CTfile wedges have their narrow end at the first atom.
      neighbors[i].push({j,bond,wedge});
      neighbors[j].push({j:i,bond,wedge:0});
    }
    for (const [i,links] of neighbors.entries()) {
      if ((links.length!==3 && links.length!==4) || !links.some(link=>link.wedge)) continue;
      const initial = links.map(({j})=>difference(source.atoms[j],source.atoms[i]));
      if (initial.every(v=>Math.abs(v[2])<1e-6)) {
        for (const [k,v] of initial.entries()) v[2]=links[k].wedge*Math.hypot(v[0],v[1]);
      }
      // For a fourth implicit ligand the origin has the same sign as the
      // missing vertex, provided that the center lies inside its tetrahedron.
      const expected = handedness(initial);
      const actual = handedness(links.map(({j})=>difference(reference[j],reference[i])));
      if (!(Math.abs(expected)>1e-6 && Math.abs(actual)>1e-6 && expected*actual>0)) {
        throw Error(`原子${i+1}のくさび結合と生成後の立体配置が一致しないか、配置を判定できません。元の構造を保持しました。`);
      }
    }
    for (const bond of source.bonds) {
      if (bond.order!==2 || Number(bond.mol?.props?.CFG)===2) continue;
      const b=index.get(bond.atom1), c=index.get(bond.atom2);
      if (source.atoms[b].element!=='C' || source.atoms[c].element!=='C') continue;
      // Compare the same numbered substituents rather than assigning CIP
      // labels. Exclude terminal CH2 groups, cumulated and unspecified bonds.
      const left=neighbors[b].filter(link=>link.bond!==bond),right=neighbors[c].filter(link=>link.bond!==bond);
      if (!left.length || !right.length || [...left,...right].some(({bond})=>
          bond.order!==1 || Number(bond.mol?.props?.CFG)===2)) continue;
      const a=left[0].j, d=right[0].j;
      const side = atoms=>alkeneSide(atoms[a],atoms[b],atoms[c],atoms[d]);
      const expected=side(source.atoms), actual=side(reference);
      if (Math.abs(expected)>.5 && !(Math.abs(actual)>.5 && expected*actual>0)) {
        throw Error(`原子${b+1}と${c+1}の二重結合の両側で置換基の向きが変化したか、配置を判定できません。元の構造を保持しました。`);
      }
    }
  }

  function keep3DMetadata(source, target) {
    const n = source.atoms.length;
    const reference = target.atoms.slice(0,n);
    if (reference.length !== n || source.atoms.some((atom,index)=>chemicalLabel(atom) !== chemicalLabel(reference[index])) ||
        target.atoms.slice(n).some(atom=>chemicalLabel(atom) !== 'H:0:0:0') || !preservesBonds(source,target,reference)) {
      throw Error('3D生成後に元の原子や結合を確認できないため、構造を適用しませんでした。');
    }
    check3DStereo(source,reference);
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

  MV.DrawingTransfer = {parseCDXML,serializeCDXML,checkSmiles,loadSmiles,checkedMolecule,mappedSmiles,parseGeneratedMol,prepare,equivalent,molFor3D,keep3DMetadata};
})(window);
