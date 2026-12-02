(function (global) {
  "use strict";

  const MV = global.MoleculeVisualizer = global.MoleculeVisualizer || {};

  const MAX_MACROMOLECULE_ATOMS = 12000;

  const DEFAULT_VIEW_SETTINGS = {
    style: "stickball",
    showElementLabels: false,
    showIndexLabels: false,
    showAxes: false,
    atomOpacity: 1,
    bondOpacity: 1
  };

  const counters = {
    atom: 1,
    bond: 1
  };

  function nextId(prefix, key) {
    return `${prefix}${counters[key]++}`;
  }

  function bumpCounterFromId(id, key) {
    const match = String(id || "").match(/\d+$/);
    if (!match) return;
    const n = Number(match[0]);
    if (Number.isFinite(n) && n >= counters[key]) counters[key] = n + 1;
  }

  // Independent files may assign unrelated IDs. Within a saved project,
  // a shared atom ID cannot change its file-order index along a path.
  function requireFullOccupancy(atoms) {
    if (atoms.some(a=>a.xyzExtras?.occupancy && Number(a.xyzExtras.occupancy.values?.[0])!==1)) {
      throw Error('部分占有または占有率不明のサイトがあります。全サイトの占有を確定した構造を用意してください。');
    }
  }

  function checkPathOrder(frames) {
    const elements = frames[0].atoms.map(a => a.element);
    const seen = new Map();
    for (const {atoms} of frames) {
      if (atoms.length !== elements.length) throw Error('全ノードの原子数を一致させてください。');
      atoms.forEach((atom, i) => {
        if (atom.element !== elements[i]) throw Error(`File-order ${i+1}: ${elements[i]} と ${atom.element} の元素が異なります。原子順序を揃えてください。`);
        if (!atom.id) return;
        if (seen.has(atom.id) && seen.get(atom.id) !== i) throw Error('原子IDとFile-orderが一致しません。経路の全ノードで同じ原子を同じ番号にしてください。');
        seen.set(atom.id, i);
      });
    }
  }

  const vectorColumns = new Set(['force', 'forces', 'vel', 'velocity', 'velocities', 'velo', 'momenta']);

  function rotateCartesianLocks(locked, rotation) {
    if (!Array.isArray(locked) || locked.length !== 3 || !locked.every(flag => typeof flag === 'boolean')) {
      throw Error('方向固定の設定が不正です。拘束一覧で指定を確認してください。');
    }
    return rotation.map(row => {
      const mapped = locked.filter((_, i) => Math.abs(row[i]) > 1e-10);
      if (mapped.some(flag => flag !== mapped[0])) {
        throw Error('回転後のCartesian方向固定をX・Y・Zの組合せで表せません。該当する方向固定を解除してから回転してください。');
      }
      return mapped[0];
    });
  }

  // Call this with new atom objects and a new metadata object, before applying a rigid rotation.
  function rotateCartesianProperties(atoms, metadata, rotation) {
    const fixed = metadata.optimization?.fixedComponents;
    if (fixed?.length) {
      const fixedComponents = fixed.map(row => row.enabled === false || row.basis === 'fractional'
        ? row
        : {...row, axes: rotateCartesianLocks(row.axes, rotation)});
      metadata.optimization = {...metadata.optimization, fixedComponents};
    }
    for (const atom of atoms) {
      if (!metadata.selectiveImported && metadata.sourceFormat === 'espresso' && atom.selective) {
        atom.selective = rotateCartesianLocks(atom.selective.map(flag => flag.toUpperCase() === 'F'), rotation)
          .map(locked => locked ? 'F' : 'T');
      }
      if (!atom.xyzExtras) continue;
      for (const [name, column] of Object.entries(atom.xyzExtras)) {
        if (!vectorColumns.has(name.toLowerCase()) || column.type !== 'R' || column.values.length !== 3) continue;
        const vector = column.values.map(value => Number(String(value).replace(/[dD]/g, 'e')));
        if (!vector.every(Number.isFinite)) throw Error('拡張XYZのベクトル列に有限でない値があります。');
        const values = rotation.map(row => row.reduce((sum, x, i) => sum + x * vector[i], 0));
        if (!values.every(Number.isFinite)) throw Error('変換後の拡張XYZのベクトル列が有限でありません。');
        atom.xyzExtras = {...atom.xyzExtras, [name]: {...column, values: values.map(String)}};
      }
    }
  }

  function createAtom(data) {
    const atom = {
      id: data.id || nextId("a", "atom"),
      element: data.element || data.elem || "C",
      x: Number(data.x) || 0,
      y: Number(data.y) || 0,
      z: Number(data.z) || 0,
      charge: Number(data.charge) || 0,
      mol: data.mol ? JSON.parse(JSON.stringify(data.mol)) : undefined,
      xyzExtras: data.xyzExtras ? JSON.parse(JSON.stringify(data.xyzExtras)) : undefined,
      selective: data.selective ? data.selective.slice() : undefined
    };
    if (data.protein) atom.protein = { ...data.protein };
    if (data.nucleotide) atom.nucleotide = { ...data.nucleotide };
    bumpCounterFromId(atom.id, "atom");
    return atom;
  }

  function createBond(data) {
    const bond = {
      id: data.id || nextId("b", "bond"),
      atom1: data.atom1,
      atom2: data.atom2,
      order: data.order || 1,
      type: data.type || "covalent",
      mol: data.mol ? JSON.parse(JSON.stringify(data.mol)) : undefined,
      source: data.source || "manual"
    };
    bumpCounterFromId(bond.id, "bond");
    return bond;
  }

  // Only trajectory frames are immutable. The editable current frame, its
  // metadata and each trajectory's index array remain independent.
  const frozenFrames=new WeakSet();
  function freezeTree(value){if(value&&typeof value==='object'&&!Object.isFrozen(value)){for(const child of Object.values(value))freezeTree(child);Object.freeze(value);}return value;}
  function shareTrajectory(frames){
    return frames.map((frame,i)=>{
      if(frozenFrames.has(frame))return frame;
      const snapshot=freezeTree(JSON.parse(JSON.stringify(frame)));frozenFrames.add(snapshot);
      frames[i]=snapshot;return snapshot;
    });
  }
  function cloneMetadata(metadata,share=false){
    const trajectory=metadata?.trajectory,rest={...metadata};
    if(trajectory)rest.trajectory=null;
    const result=JSON.parse(JSON.stringify(rest));
    if(trajectory)result.trajectory=share?shareTrajectory(trajectory):JSON.parse(JSON.stringify(trajectory));
    return result;
  }

  function createState(options) {
    const opts = options || {};
    return {
      atoms: (opts.atoms || []).map(createAtom),
      bonds: (opts.bonds || []).map(createBond),
      selectedAtomIds: new Set(opts.selectedAtomIds || []),
      selectedBondIds: new Set(opts.selectedBondIds || []),
      metadata: Object.assign({
        title: "",
        sourceFormat: "xyz",
        bondsInferred: false,
        manualBondIds: []
      }, Object.isFrozen(opts.metadata)?cloneMetadata(opts.metadata,true):opts.metadata || {}),
      viewSettings: Object.assign({}, DEFAULT_VIEW_SETTINGS, opts.viewSettings || {})
    };
  }

  function cloneState(state, shareFrames=false) {
    return createState({
      atoms: state.atoms.map(a => ({
        id: a.id,
        element: a.element,
        x: a.x,
        y: a.y,
        z: a.z,
        charge: a.charge || 0, mol: a.mol,
        xyzExtras: a.xyzExtras, selective: a.selective, protein: a.protein, nucleotide: a.nucleotide
      })),
      bonds: state.bonds.map(b => ({
        id: b.id,
        atom1: b.atom1,
        atom2: b.atom2,
        order: b.order || 1,
        type: b.type || "covalent",
        mol: b.mol, source: b.source || "manual"
      })),
      selectedAtomIds: Array.from(state.selectedAtomIds || []),
      selectedBondIds: Array.from(state.selectedBondIds || []),
      metadata: cloneMetadata(state.metadata,shareFrames),
      viewSettings: Object.assign({}, state.viewSettings || {})
    });
  }

  function atomIds(state) {
    return state.atoms.map(atom => atom.id);
  }

  function hasAtom(state, atomId) {
    return state.atoms.some(atom => atom.id === atomId);
  }

  function sanitizeSelection(state) {
    const validAtomIds = new Set(atomIds(state));
    const validBondIds = new Set(state.bonds.map(bond => bond.id));
    state.selectedAtomIds = new Set(Array.from(state.selectedAtomIds || []).filter(id => validAtomIds.has(id)));
    state.selectedBondIds = new Set(Array.from(state.selectedBondIds || []).filter(id => validBondIds.has(id)));
  }

  function normalizeBondKey(atom1, atom2) {
    return [atom1, atom2].sort().join("::");
  }

  function findBondBetween(state, atom1, atom2) {
    const key = normalizeBondKey(atom1, atom2);
    return state.bonds.find(bond => normalizeBondKey(bond.atom1, bond.atom2) === key) || null;
  }

  function setSelectedBonds(state, bondIdList) {
    const validBondIds = new Set(state.bonds.map(bond => bond.id));
    state.selectedBondIds = new Set(bondIdList.filter(id => validBondIds.has(id)));
  }

  function toggleBondSelection(state, bondId, additive) {
    const exists = state.bonds.some(bond => bond.id === bondId);
    if (!exists) return;
    const next = additive ? new Set(state.selectedBondIds) : new Set();
    if (next.has(bondId)) next.delete(bondId);
    else next.add(bondId);
    state.selectedBondIds = next;
  }

  function addOrUpdateBond(state, atom1, atom2, order, type, source) {
    if (!atom1 || !atom2 || atom1 === atom2 || !hasAtom(state, atom1) || !hasAtom(state, atom2)) return null;
    state.metadata.suppressedBondKeys=(state.metadata.suppressedBondKeys||[]).filter(k=>k!==normalizeBondKey(atom1,atom2));
    const existing = findBondBetween(state, atom1, atom2);
    if (existing) {
      existing.order = Number(order) || existing.order || 1;
      existing.type = type || existing.type || "covalent";
      existing.source = source || existing.source || "manual";
      return existing;
    }
    const bond = createBond({
      atom1,
      atom2,
      order: Number(order) || 1,
      type: type || "covalent",
      source: source || "manual"
    });
    state.bonds.push(bond);
    return bond;
  }

  function removeSelectedBonds(state) {
    const removed = new Set(state.selectedBondIds);
    state.metadata.suppressedBondKeys = [...new Set([...(state.metadata.suppressedBondKeys||[]), ...state.bonds.filter(b=>removed.has(b.id)).map(b=>normalizeBondKey(b.atom1,b.atom2))])];
    state.bonds = state.bonds.filter(bond => !removed.has(bond.id));
    state.selectedBondIds.clear();
  }

  function updateSelectedBonds(state, data) {
    state.bonds.forEach(bond => {
      if (!state.selectedBondIds.has(bond.id)) return;
      if (data.order != null) bond.order = Number(data.order) || 1;
      if (data.type) bond.type = data.type;
      if (data.source) bond.source = data.source;
    });
  }

  function setSelectedAtoms(state, atomIdList) {
    const validAtomIds = new Set(atomIds(state));
    state.selectedAtomIds = new Set(atomIdList.filter(id => validAtomIds.has(id)));
  }

  function toggleAtomSelection(state, atomId, additive) {
    if (!hasAtom(state, atomId)) return;
    const next = additive ? new Set(state.selectedAtomIds) : new Set();
    if (next.has(atomId)) next.delete(atomId);
    else next.add(atomId);
    state.selectedAtomIds = next;
  }

  function selectAllAtoms(state) {
    state.selectedAtomIds = new Set(atomIds(state));
  }

  function invertAtomSelection(state) {
    const next = new Set();
    state.atoms.forEach(atom => {
      if (!state.selectedAtomIds.has(atom.id)) next.add(atom.id);
    });
    state.selectedAtomIds = next;
  }

  function removeSelectedAtoms(state) {
    const removed = new Set(state.selectedAtomIds);
    state.atoms = state.atoms.filter(atom => !removed.has(atom.id));
    state.bonds = state.bonds.filter(bond => !removed.has(bond.atom1) && !removed.has(bond.atom2));
    state.selectedAtomIds.clear();
    state.selectedBondIds.clear();
  }

  function replaceBonds(state, bonds, inferred) {
    state.bonds = bonds.map(createBond);
    state.metadata = Object.assign({}, state.metadata, { bondsInferred: Boolean(inferred) });
    sanitizeSelection(state);
  }

  function mergeInferredBonds(state, inferredBonds) {
    const manual = state.bonds.filter(bond => bond.source !== "inferred");
    const occupied = new Set(manual.map(bond => normalizeBondKey(bond.atom1, bond.atom2)));
    const inferred = [];
    inferredBonds.forEach(bond => {
      const key = normalizeBondKey(bond.atom1, bond.atom2);
      if (occupied.has(key) || (state.metadata.suppressedBondKeys||[]).includes(key)) return;
      inferred.push(createBond(Object.assign({}, bond, { source: "inferred" })));
      occupied.add(key);
    });
    state.bonds = manual.concat(inferred);
    state.metadata = Object.assign({}, state.metadata, {
      bondsInferred: true,
      manualBondIds: manual.map(bond => bond.id)
    });
    sanitizeSelection(state);
  }

  MV.Model = {
    DEFAULT_VIEW_SETTINGS,
    MAX_MACROMOLECULE_ATOMS,
    createAtom,
    checkPathOrder,
    rotateCartesianProperties,
    requireFullOccupancy,
    createBond,
    createState,
    cloneState,
    shareTrajectory,
    cloneEditableState:state=>cloneState(state,true),
    setSelectedAtoms,
    setSelectedBonds,
    toggleAtomSelection,
    toggleBondSelection,
    selectAllAtoms,
    invertAtomSelection,
    removeSelectedAtoms,
    addOrUpdateBond,
    removeSelectedBonds,
    updateSelectedBonds,
    replaceBonds,
    mergeInferredBonds,
    findBondBetween,
    normalizeBondKey,
    sanitizeSelection
  };
})(window);

