const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),test=require('node:test');
const {atom,seqres,pdb}=require('./pdb-sequence-fixture.cjs');
const context=vm.createContext({window:{},console});
for(const file of ['model','bonding','geometry','io','molfile','periodic','formats','structure-import']){
  const filename=path.join(__dirname,'..',file+'.js');
  vm.runInContext(fs.readFileSync(filename,'utf8'),context,{filename});
}
const {Model,Formats,IO,Periodic}=context.window.MoleculeVisualizer;
const plain=value=>JSON.parse(JSON.stringify(value));
const seq=state=>plain(Formats.nucleotideSequences(state));
const parse=()=>Formats.parse(pdb,'pdb');
const codes=row=>row.residues.map(r=>r.base).join('');

test('PDB sequence aligns across gaps and insertion codes, selects one alternate, and uses MODRES',()=>{
  const s=parse(),rows=seq(s),a=rows.find(r=>r.chain==='A');
  assert.equal(codes(a),'ATCU');
  assert.equal(a.declared,true);
  assert.equal(a.unmapped,false);
  assert.deepEqual(a.residues.map(r=>r.atomIds.length),[2,0,1,1]);
  assert.equal(a.residues[2].sequence,10);
  assert.equal(a.residues[2].insertion,'A');
  assert.equal(a.residues[3].residue,'PSU');
  assert.equal(s.atoms.find(a=>a.nucleotide?.insertion==='A').x,5.2);
  assert.ok(!s.atoms.some(a=>a.nucleotide?.sequence===99),'unannotated free base is not a polymer residue');
});

test('repeated bases never guess positions, wholly unobserved chains are visible, and TER separates segments',()=>{
  const rows=seq(parse());
  const ambiguous=rows.find(r=>r.chain==='T'&&r.declared);
  assert.equal(ambiguous.unmapped,true);
  assert.deepEqual(ambiguous.residues.map(r=>r.atomIds.length),[0,0,1]);
  const observed=rows.find(r=>r.chain==='T'&&!r.declared);
  assert.equal(codes(observed),'GC');
  assert.equal(observed.residues[0].sequence,-1);
  assert.equal(observed.residues[0].atomIds.length,1);
  assert.equal(rows.find(r=>r.chain==='Z').residues[0].atomIds.length,0);
  const segments=rows.filter(r=>r.chain==='U');
  assert.equal(segments.length,2);
  assert.notEqual(segments[0].segment,segments[1].segment);
});

test('project round-trip, model switching, deletion and periodic copies maintain valid atom IDs',()=>{
  const imported=parse(),before=seq(imported);
  const s=IO.parseProject(IO.stateToProjectText(imported));
  assert.deepEqual(seq(s),before);
  const frame=Model.createState(s.metadata.trajectory[1]);
  assert.equal(seq(frame)[0].residues[0].atomIds.length,1);
  assert.notEqual(seq(frame)[0].residues[0].atomIds[0],before[0].residues[0].atomIds[0]);
  const duplicate=Model.cloneEditableState(s);
  assert.notEqual(duplicate.atoms[0].nucleotide,s.atoms[0].nucleotide);
  const edited=Model.cloneEditableState(s),toDelete=edited.atoms[0].id;
  edited.atoms.splice(0,1);
  assert.equal(seq(edited)[0].residues[0].atomIds.length,1);
  assert.ok(!seq(edited).flatMap(row=>row.residues.flatMap(r=>r.atomIds)).includes(toDelete));
  edited.metadata.cell=Periodic.cell([[50,0,0],[0,50,0],[0,0,50]],[true,true,true]);
  const expanded=seq(Periodic.supercell(edited,[2,1,1]));
  assert.equal(expanded[0].residues[0].atomIds.length,1,'the original position binds the original residue only');
  assert.equal(expanded.filter(r=>r.chain==='A'&&!r.declared).length,1,'periodic image can be selected separately');
});

test('SEQRES entries across wrapped records preserve order and duplicates',()=>{
  const input=[seqres(' ',Array(13).fill('DA'),1,14),seqres(' ',['DC'],2,14),
    atom({serial:1,residue:'DC',seq:2,chain:' '})].join('\n');
  const rows=seq(Formats.parse(input,'pdb'));
  assert.equal(rows.length,1);
  assert.equal(codes(rows[0]),'A'.repeat(13)+'C');
  assert.equal(rows[0].residues.at(-1).atomIds.length,1);
});
