function atom({serial, name = 'P', alt = '', residue, chain = 'A', seq, insertion = '', record = 'ATOM', occ=1}) {
  return record.padEnd(6) + String(serial).padStart(5) + ' ' + (' ' + name).padEnd(4) +
    alt.padEnd(1) + residue.padStart(3) + ' ' + chain + String(seq).padStart(4) + insertion.padEnd(1) +
    '   ' + (serial * 1.3).toFixed(3).padStart(8) + '   0.000   0.000' +
    occ.toFixed(2).padStart(6) + '  10.00          ' + name[0].padStart(2);
}
function seqres(chain, residues, row=1, total=residues.length){
  return 'SEQRES ' + String(row).padStart(3) + ' ' + chain + ' ' +
    String(total).padStart(4) + '  ' + residues.map(r=>r.padStart(3)).join(' ');
}
function modres(residue,chain,seq,insertion,parent){
  return 'MODRES 0ABC '+residue.padStart(3)+' '+chain+' '+String(seq).padStart(4)+insertion.padEnd(1)+' '+parent.padStart(3);
}
const header = [seqres('A',['DA','DT','DC','PSU']),seqres('T',['G','G','C']),seqres('Z',['DT']),
  modres('PSU','A',20,'','U')];
const model1 = [
  atom({serial:1,residue:'DA',seq:10}),
  atom({serial:2,residue:'DA',seq:10,name:'N9'}),
  atom({serial:3,residue:'DC',seq:10,insertion:'A',alt:'A',occ:.10}),
  atom({serial:4,residue:'DC',seq:10,insertion:'A',alt:'B',occ:.90}),
  atom({serial:5,residue:'PSU',seq:20,record:'HETATM'}),
  atom({serial:6,residue:'A',seq:99,record:'HETATM'}),
  atom({serial:7,residue:'G',seq:-1,chain:'T'}),
  atom({serial:8,residue:'C',seq:0,chain:'T'}),
  atom({serial:9,residue:'A',seq:10,chain:'U'}),
  'TER',
  atom({serial:10,residue:'U',seq:10,chain:'U'})
];
const model2 = model1.filter(l=>!l.startsWith('ATOM      2')&&!l.startsWith('ATOM      8'));
const pdb = ['HEADER    SYNTHETIC SELECTABLE NUCLEOTIDE FIXTURE', 'TITLE     Sequence fixture', ...header,
  'MODEL        1', ...model1, 'ENDMDL', 'MODEL        2', ...model2, 'ENDMDL', 'END'].join('\n');
module.exports={atom,seqres,pdb};
