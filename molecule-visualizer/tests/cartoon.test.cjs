const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const test=require('node:test');
const vm=require('node:vm');

const context=vm.createContext({window:{},console});
for(const file of ['model','bonding','geometry','io','molfile','periodic','formats','structure-import','cartoon']){
  const filename=path.join(__dirname,'..',file+'.js');
  vm.runInContext(fs.readFileSync(filename,'utf8'),context,{filename});
}
const {Model,Formats,Cartoon,Periodic}=context.window.MoleculeVisualizer;
const pdb=fs.readFileSync(path.join(__dirname,'fixtures','secondary-structure.pdb'),'utf8');
const fixture=()=>Formats.parse(pdb,'auto',{filename:'secondary-structure.pdb'});
const plain=value=>JSON.parse(JSON.stringify(value));

test('PDB annotations color the proper residues, replace only rendered backbone, and survive copying',()=>{
  const model=fixture(),cartoon=Cartoon.prepare(model.atoms);
  assert.equal(model.atoms.length,36);
  assert.deepEqual(plain(cartoon.residueCounts),{helix:3,sheet:3,coil:1});
  assert.equal(cartoon.chainRuns,1);
  assert.equal(cartoon.backboneIds.size,28);
  assert.ok(cartoon.backboneIds.has(model.atoms[0].id));
  assert.ok(!cartoon.backboneIds.has(model.atoms[4].id));
  assert.ok(!cartoon.backboneIds.has(model.atoms.at(-1).id));
  assert.equal(model.atoms[0].protein.kind,'helix');
  assert.equal(model.atoms[20].protein.kind,'sheet');
  const copy=Model.cloneEditableState(model);
  assert.notEqual(copy.atoms[0].protein,model.atoms[0].protein);
  assert.deepEqual(plain(Cartoon.prepare(copy.atoms).residueCounts),plain(cartoon.residueCounts));
});

test('PDB insertion codes, selected residue conformer, TER and missing C-alpha are respected',()=>{
  const lines=pdb.split('\n');
  const field=(line,index,value,size=value.length)=>line.slice(0,index)+value+line.slice(index+size);
  let found=lines.findIndex(l=>l.startsWith('ATOM')&&l.slice(12,16).trim()==='CA'&&Number(l.slice(22,26))===2);
  let a=field(lines[found],16,'A');
  a=field(a,54,'  0.20');
  let b=field(a,16,'B');
  b=field(b,6,'   37');
  b=field(b,54,'  0.80');
  lines.splice(found,1,a,b);
  const input=lines.flatMap(line=>{
    if(!line.startsWith('ATOM'))return [line];
    const res=Number(line.slice(22,26)),name=line.slice(12,16).trim();
    if(res===3)return [field(line,22,'   2A')];
    if(res===4&&name==='CA')return [];
    return res===5&&name==='N'?['TER',line]:[line];
  }).join('\n');
  const model=Formats.parse(input,'pdb'),cartoon=Cartoon.prepare(model.atoms);
  assert.equal(model.atoms.length,35);
  assert.equal(cartoon.chainRuns,2);
  assert.deepEqual(plain(cartoon.residueCounts),{helix:3,sheet:3,coil:0});
  const selected=model.atoms.find(a=>a.protein?.sequence===2&&a.protein.name==='CA'&&a.protein.insertion==='');
  assert.equal(selected.protein.alt,'B');
  assert.ok(model.metadata.importWarnings.some(w=>w.includes('代替位置')));
  assert.ok(model.atoms.some(a=>a.protein?.sequence===2&&a.protein.insertion==='A'&&a.protein.kind==='helix'));
  const isolated=model.atoms.find(a=>a.protein?.sequence===4);
  assert.ok(!cartoon.backboneIds.has(isolated.id),'missing C-alpha leaves the existing atoms visible');
});

test('macromolecular mmCIF uses Cartesian coordinates and labels, shares annotations between models, and does not expand the crystal',()=>{
  const cif=`data_fixture
_cell.length_a 30
_cell.length_b 40
_cell.length_c 50
_cell.angle_alpha 90
_cell.angle_beta 90
_cell.angle_gamma 90
_symmetry.space_group_name_H-M 'P 21 21 21'
_entity_poly.entity_id 1
_entity_poly.type 'polypeptide(L)'
loop_
_struct_conf.conf_type_id
_struct_conf.beg_label_asym_id
_struct_conf.beg_label_seq_id
_struct_conf.end_label_asym_id
_struct_conf.end_label_seq_id
_struct_conf.beg_auth_asym_id
_struct_conf.beg_auth_seq_id
_struct_conf.end_auth_asym_id
_struct_conf.end_auth_seq_id
HELX_P AA 1 AA 2 A -1 A 0
STRN_P AA 3 AA 4 A 3 A 4
loop_
_atom_site.group_PDB
_atom_site.id
_atom_site.type_symbol
_atom_site.label_atom_id
_atom_site.label_comp_id
_atom_site.label_asym_id
_atom_site.label_entity_id
_atom_site.label_seq_id
_atom_site.auth_asym_id
_atom_site.auth_seq_id
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
_atom_site.pdbx_PDB_model_num
ATOM 1 C CA ALA AA 1 1 A -1 0 0 0 1
ATOM 2 C CA ALA AA 1 2 A 0 3.8 0.4 0 1
ATOM 3 C CA ALA AA 1 3 A 3 7.5 -0.1 0 1
ATOM 4 C CA ALA AA 1 4 A 4 11.2 .3 0 1
ATOM 5 C CA ALA AA 1 1 A -1 0 0 3 2
ATOM 6 C CA ALA AA 1 2 A 0 3.8 .4 3 2
ATOM 7 C CA ALA AA 1 3 A 3 7.5 -.1 3 2
ATOM 8 C CA ALA AA 1 4 A 4 11.2 .3 3 2
`;
  const model=Formats.parse(cif,'auto',{filename:'fixture.cif'});
  assert.equal(model.metadata.sourceFormat,'mmcif');
  assert.equal(model.metadata.cell,null);
  assert.equal(model.metadata.crystalCell.vectors[0][0],30);
  assert.equal(model.metadata.trajectory.length,2);
  for(const frame of model.metadata.trajectory){
    assert.deepEqual(plain(Cartoon.prepare(frame.atoms).residueCounts),{helix:2,sheet:2,coil:0});
    assert.equal(frame.atoms[0].protein.chain,'AA');
    assert.equal(frame.atoms.length,4);
  }
  assert.equal(model.metadata.trajectory[1].atoms[2].z,3);
});

test('camera motion reuses strips while moving a backbone atom updates them',()=>{
  const model=fixture(),atom=model.atoms[1],original=Cartoon.prepare(model.atoms);
  const view={ctx:{polygons:[],save(){},restore(){},beginPath(){this.points=[];},
    moveTo(x,y){this.points.push([x,y]);},lineTo(x,y){this.points.push([x,y]);},closePath(){},fill(){this.polygons.push(this.points);}},
    state:model,rotate:p=>p,panX:0,panY:0};
  Cartoon.draw(view,original,{x:0,y:0,z:0},7,400,250,'backbone');
  assert.equal(view.ctx.polygons.length,24);
  assert.ok(view.ctx.polygons.flat(2).every(Number.isFinite));
  assert.equal(Cartoon.prepare(model.atoms),original);
  atom.x+=.1;
  assert.notEqual(Cartoon.prepare(model.atoms),original);
  const changed=Cartoon.prepare(model.atoms);
  assert.notDeepEqual(Array.from(changed.vertices),Array.from(original.vertices));
  assert.equal(Cartoon.prepare(model.atoms),changed);
});

test('a macromolecule exceeding the legacy small-structure cap retains all residues',()=>{
  const rows=[];
  for(let seq=1;seq<=2400;seq++){
    const x=((seq-1)%20)*3.8,y=Math.floor((seq-1)/20)*3.8;
    const serial=String(seq).padStart(5),n=String(seq).padStart(4);
    rows.push('ATOM  '+serial+'  CA  ALA A'+n+'    '+
      [x,y,0].map(value=>value.toFixed(3).padStart(8)).join('')+'  1.00 20.00           C');
  }
  const model=Formats.parse(rows.join('\n'),'pdb'),cartoon=Cartoon.prepare(model.atoms);
  assert.equal(model.atoms.length,2400);
  assert.equal(cartoon.backboneIds.size,2400);
  assert.equal(cartoon.residueCounts.coil,2400);
  assert.ok(cartoon.chainRuns>1,'rendering does not connect geometrically distant C-alpha records');
  assert.equal(Cartoon.prepare(model.atoms),cartoon);
});

test('supercell copies keep ribbon chains separate and preserve the source segment',()=>{
  const model=fixture();
  model.metadata.cell=Periodic.cell([[35,0,0],[0,35,0],[0,0,35]]);
  const doubled=Periodic.supercell(model,[2,1,1]),cartoon=Cartoon.prepare(doubled.atoms);
  assert.equal(cartoon.chainRuns,2);
  assert.equal(cartoon.backboneIds.size,56);
  assert.deepEqual(plain(cartoon.residueCounts),{helix:6,sheet:6,coil:2});
  assert.equal(doubled.atoms[0].protein.segment,model.atoms[0].protein.segment);
  assert.notEqual(doubled.atoms[36].protein.segment,doubled.atoms[0].protein.segment);
});
