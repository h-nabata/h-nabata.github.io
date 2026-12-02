/* Structural text readers. CIF syntax follows IUCr CIF 1.1; PDB uses wwPDB 3.3.
 * Read coordinates/topology, not the simulation settings of quantum inputs.
 */
(function(global){
  'use strict';
  const MV=global.MoleculeVisualizer,IO=MV.IO,M=MV.Model,P=MV.Periodic;
  const newline=t=>String(t).replace(/^\uFEFF/,'').replace(/\r\n|[\r\u0085\u2028\u2029]/g,'\n');
  const number=t=>{const v=String(t??'').replace(/\(\d+\)(?=[eE]|$)/,'').replace(/[dD]/,'e');if(!v.trim()||!Number.isFinite(Number(v)))throw Error('数値を読み取れません: '+t);return Number(v);};
  function element(s){s=String(s).replace(/\d+[+-]$|[+-]$/,'');if(s==='D'||s==='T')return 'H';const e=s[0]?.toUpperCase()+s.slice(1).toLowerCase();if(!IO.ELEMENTS.includes(e))throw Error('元素を特定できません: '+s);return e;}
  function atom(e,p,extra={}){const v=p.map(number);if(v.length!==3)throw Error('座標は3成分必要です。');return M.createAtom({element:element(e),x:v[0],y:v[1],z:v[2],...(['D','T'].includes(e)?{mol:{props:{MASS:e==='D'?'2':'3'}}}:{}),...extra});}
  function make(atoms,title,format,cell=null){
    const cap=['pdb','mmcif'].includes(format)?M.MAX_MACROMOLECULE_ATOMS:2000;
    if(!atoms.length||atoms.length>cap)throw Error('構造は1〜'+cap+'原子にしてください。');
    const s=M.createState({atoms,metadata:{title,sourceFormat:format,cell}});
    MV.Bonding.refreshInferredBonds(s);return s;
  }
  function frames(states){if(!states.length||states.length>200||states.reduce((n,s)=>n+s.atoms.length,0)>100000)throw Error('構造列は200フレーム・合計100000原子までです。');const s=states[0];if(states.length>1){s.metadata.trajectory=states.map(P.snapshot);s.metadata.frameIndex=0;}return s;}
  function sdf(text){
    // Remove only the record separator's own newline; MOL may have an empty title.
    const records=newline(text).split(/^\$\$\$\$[^\S\n]*\n?/m).filter(s=>s.trim());
    return frames(records.map(t=>{const s=IO.parseMolToState(t);s.metadata.sourceFormat='sdf';return s;}));
  }
  function cellParameters(a,b,c,alpha,beta,gamma){
    [a,b,c,alpha,beta,gamma]=[a,b,c,alpha,beta,gamma].map(number);if(Math.min(a,b,c)<=0||[alpha,beta,gamma].some(x=>x<=0||x>=180))throw Error('格子定数・角度が不正です。');
    const [ca,cb,cg]=[alpha,beta,gamma].map(x=>Math.cos(x*Math.PI/180)),sg=Math.sin(gamma*Math.PI/180),cx=c*cb,cy=c*(ca-cb*cg)/sg,cz2=c*c-cx*cx-cy*cy;if(cz2<=0)throw Error('格子角が特異です。');return P.cell([[a,0,0],[b*cg,b*sg,0],[cx,cy,Math.sqrt(cz2)]]);
  }
  function cifTokens(text){
    const result=[];let i=0;
    while(i<text.length){
      if(/\s/.test(text[i])){i++;continue;}if(text[i]==='#'){while(i<text.length&&text[i]!=='\n')i++;continue;}
      if(text[i]===';'&&(i===0||text[i-1]==='\n')){const end=text.indexOf('\n;',i+1);if(end<0)throw Error('CIFの複数行文字列が閉じていません。');result.push({v:text.slice(i+1,end),quoted:true});i=end+2;continue;}
      if(text[i]==="'"||text[i]==='"'){const quote=text[i++],start=i;while(i<text.length&&!(text[i]===quote&&(i+1===text.length||/\s/.test(text[i+1]))))i++;if(i===text.length)throw Error('CIFの引用符が閉じていません。');result.push({v:text.slice(start,i++),quoted:true});continue;}
      const start=i;while(i<text.length&&!/\s/.test(text[i]))i++;result.push({v:text.slice(start,i),quoted:false});
    }return result;
  }
  const cifKey=s=>s.toLowerCase().replace(/[.\-]/g,'_');
  function cifBlocks(text){
    if(/^#\\#CIF_2\.0/.test(text))throw Error('CIF 2.0の複合値は未対応です。CIF 1.1で保存してください。');
    const tokens=cifTokens(text),blocks=[];let block=null,i=0;
    const reserved=t=>!t.quoted&&/^(?:_|data_|loop_|stop_|save_|global_)/i.test(t.v);
    while(i<tokens.length){
      const t=tokens[i++],v=t.v;
      if(!t.quoted&&/^data_/i.test(v)){block={name:v.slice(5),tags:{},loops:[]};blocks.push(block);continue;}
      if(!block)throw Error('CIFのdata_ブロックがありません。');
      if(!t.quoted&&/^loop_$/i.test(v)){
        const headers=[];while(tokens[i]&&!tokens[i].quoted&&tokens[i].v.startsWith('_'))headers.push(cifKey(tokens[i++].v));if(!headers.length)throw Error('CIF loop_に項目名がありません。');
        const values=[];while(tokens[i]&&!reserved(tokens[i]))values.push(tokens[i++].v);if(values.length%headers.length)throw Error('CIFループの列数が一致しません。');
        block.loops.push({headers,rows:Array.from({length:values.length/headers.length},(_,j)=>Object.fromEntries(headers.map((h,k)=>[h,values[j*headers.length+k]])))});continue;
      }
      if(!t.quoted&&v.startsWith('_')){if(!tokens[i]||reserved(tokens[i]))throw Error('CIF項目の値がありません: '+v);block.tags[cifKey(v)]=tokens[i++].v;continue;}
      if(/^stop_$/i.test(v))continue;throw Error('CIFの項目を読み取れません: '+v);
    }return blocks;
  }
  function symmetry(operation){
    const parts=operation.toLowerCase().replace(/\s+/g,'').split(',');if(parts.length!==3)throw Error('CIF対称操作は3成分必要です。');
    const coefficients=parts.map(expr=>{
      const terms=expr.match(/[+-]?[^+-]+/g)||[],c=[0,0,0,0];if(terms.join('')!==expr)throw Error('CIF対称操作が不正です。');
      for(let term of terms){let sign=1;if(term[0]==='-'){sign=-1;term=term.slice(1);}else if(term[0]==='+')term=term.slice(1);
        if(/^[xyz]$/.test(term))c['xyz'.indexOf(term)]+=sign;
        else if(/^\d+(?:\.\d+)?(?:\/\d+)?$/.test(term)){const [n,d='1']=term.split('/');if(Number(d)===0)throw Error('対称操作の分母が0です。');c[3]+=sign*Number(n)/Number(d);}
        else throw Error('CIF対称操作の未対応表記です: '+operation);
      }return c;
    });return f=>coefficients.map(c=>c[3]+c[0]*f[0]+c[1]*f[1]+c[2]*f[2]);
  }
  function cif(text){
    const states=cifBlocks(text).filter(b=>b.loops.some(l=>l.headers.includes('_atom_site_fract_x')||l.headers.includes('_atom_site_cartn_x'))).map(b=>{
      const tags=b.tags,loop=b.loops.find(l=>l.headers.includes('_atom_site_fract_x')||l.headers.includes('_atom_site_cartn_x')),fractional=loop.headers.includes('_atom_site_fract_x');
      if(!fractional&&isMacromolecular(loop))return macromolecularCif(b,loop);
      const c=tags._cell_length_a?cellParameters(...['length_a','length_b','length_c','angle_alpha','angle_beta','angle_gamma'].map(k=>tags['_cell_'+k])):null;
      if(fractional&&!c)throw Error('CIFの分率座標には6個の格子定数が必要です。');
      const opNames=['_space_group_symop_operation_xyz','_symmetry_equiv_pos_as_xyz'],ops=b.loops.flatMap(l=>l.rows.flatMap(r=>opNames.filter(k=>r[k]!=null).map(k=>r[k])));for(const k of opNames)if(tags[k])ops.push(tags[k]);
      const sg=tags._space_group_name_h_m_alt||tags._symmetry_space_group_name_h_m,sgNum=tags._space_group_it_number||tags._symmetry_int_tables_number;
      if(!ops.length&&((sg&&sg.replace(/\s/g,'').toUpperCase()!=='P1')||(sgNum&&number(sgNum)!==1)))throw Error('このCIFには対称操作がありません。単位胞へ展開済みのP1形式、または対称操作付きCIFで入力してください。');
      if(ops.length>192)throw Error('対称操作は192個までです。');if(ops.length&&!c&&ops.some(x=>x.replace(/\s/g,'')!=='x,y,z'))throw Error('CIFの対称操作には格子定数が必要です。');
      const transforms=(ops.length?ops:['x,y,z']).map(symmetry),atoms=[],seen=new Set(),warnings=[];let partial=false;
      const unknownOccupancy=loop.rows.some(row=>['.','?'].includes(row._atom_site_occupancy));
      for(const row of loop.rows){
        const raw=row._atom_site_type_symbol||row._atom_site_label?.match(/^[A-Za-z]+/)?.[0],e=element(raw),occ=row._atom_site_occupancy==null?1:['.','?'].includes(row._atom_site_occupancy)?row._atom_site_occupancy:number(row._atom_site_occupancy);
        if(occ<0||occ>1)throw Error('CIF占有率は0〜1にしてください。');if(occ===0)continue;if(occ<1)partial=true;
        const pos=['x','y','z'].map(k=>number(row['_atom_site_'+(fractional?'fract_':'cartn_')+k])),f=fractional?pos:c?P.fractional(pos,c):pos;
        for(const transform of transforms){const v=c?transform(f).map(x=>((x%1)+1)%1):pos,key=(['D','T'].includes(raw)?raw:e)+':'+occ+':'+v.map(x=>c?Math.round(x*1e6)%1000000:Math.round(x*1e6)).join(',');if(seen.has(key))continue;seen.add(key);
          const cart=c?P.cartesian(v,c):v;atoms.push(atom(raw,cart,{xyzExtras:{occupancy:{type:unknownOccupancy?'S':'R',values:[String(occ)]}}}));if(atoms.length>2000)throw Error('対称展開後の原子数が2000を超えます。');
        }
      }
      if(unknownOccupancy)warnings.push('占有率が未確定のサイトがあります。計算前に占有を整理してください。');
      if(partial)warnings.push('部分占有サイトを全て表示しています。計算前に占有・disorderを整理してください。');
      const s=make(atoms,b.name||'CIF','cif',c);s.metadata.importWarnings=warnings;return s;
    });return frames(states.flat());
  }
  const standardAminoAcids='ALA ARG ASN ASP CYS GLN GLU GLY HIS ILE LEU LYS MET PHE PRO SER THR TRP TYR VAL SEC PYL ASX GLX'.split(' ');
  const modifiedAminoAcids=new Set('HYP MSE SEP TPO PTR CSO CME KCX HSD HSE HSP HID HIE HIP'.split(' '));
  const aminoAcids=new Set([...standardAminoAcids,...modifiedAminoAcids]);
  const cifValue=value=>value==null||value==='.'||value==='?'?'':String(value).trim();
  const residueNumber=value=>/^-?\d+$/.test(value??'')&&Number.isSafeInteger(Number(value))?Number(value):null;
  const compareResidues=(a,b)=>a.sequence-b.sequence||(a.insertion<b.insertion?-1:a.insertion>b.insertion?1:0);
  function addRange(ranges,chain,start,end,kind){
    if(start.sequence===null||end.sequence===null||compareResidues(start,end)>0)return;
    if(!ranges.has(chain))ranges.set(chain,[]);
    ranges.get(chain).push({start,end,kind});
  }
  function structureKind(ranges,chain,residue){
    const sections=ranges.get(chain);
    return sections?.find(({start,end})=>compareResidues(start,residue)<=0&&compareResidues(residue,end)<=0)?.kind;
  }
  function alternativeCoordinates(rows){
    if(!rows.some(row=>row.alt))return rows;
    const residues=new Map();
    for(const row of rows){
      const key=JSON.stringify([row.segment,row.chain,row.sequence,row.insertion,row.sequence===null?row.serial:null]);
      let residue=residues.get(key);
      if(!residue){residue={alternates:new Map(),common:new Set()};residues.set(key,residue);}
      row.residue=residue;
      if(!row.alt){residue.common.add(row.name);continue;}
      const stats=residue.alternates.get(row.alt)||{occupancy:0,count:0};
      stats.occupancy+=row.occupancy;
      stats.count++;
      residue.alternates.set(row.alt,stats);
    }
    for(const residue of residues.values()){
      const preferred=[...residue.alternates].sort(([a,x],[b,y])=>
        y.occupancy/y.count-x.occupancy/x.count||Number(b==='A')-Number(a==='A')||(a<b?-1:a>b?1:0))[0];
      residue.alt=preferred?.[0];
    }
    // A blank alternate ID applies to all conformers in a residue.
    return rows.filter(row=>!row.alt||(row.alt===row.residue.alt&&!row.residue.common.has(row.name)));
  }
  function molecularAtoms(rows){
    const ids=new Map();
    const selected=alternativeCoordinates(rows);
    if(selected.length>M.MAX_MACROMOLECULE_ATOMS)throw Error('構造は1〜'+M.MAX_MACROMOLECULE_ATOMS+'原子にしてください。');
    const atoms=selected.map(row=>{
      const data={charge:row.charge||0};
      if(row.protein&&row.sequence!==null)data.protein={
        name:row.name,chain:row.chain,segment:row.segment,sequence:row.sequence,
        insertion:row.insertion,residue:row.residueName,alt:row.alt,kind:row.kind||'coil'
      };
      if(row.base&&row.sequence!==null)data.nucleotide={
        chain:row.chain,segment:row.segment,sequence:row.sequence,
        insertion:row.insertion,residue:row.residueName,base:row.base
      };
      const a=atom(row.raw,row.xyz,data);
      ids.set(row.serial,a.id);
      return a;
    });
    return {atoms,ids,discardedAlternates:selected.length<rows.length};
  }
  function pdbStructureRanges(lines){
    const ranges=new Map();
    for(const l of lines){
      const isHelix=l.startsWith('HELIX '),isSheet=l.startsWith('SHEET ');
      if(!isHelix&&!isSheet)continue;
      const startChain=l[isHelix?19:21]||' ',endChain=l[isHelix?31:32]||' ';
      if(startChain!==endChain)continue;
      const start={sequence:residueNumber(l.slice(isHelix?21:22,isHelix?25:26).trim()),insertion:(l[isHelix?25:26]||'').trim()};
      const end={sequence:residueNumber(l.slice(33,37).trim()),insertion:(l[37]||'').trim()};
      addRange(ranges,startChain,start,end,isHelix?'helix':'sheet');
    }
    return ranges;
  }
  // PDB residue identifiers are author numbering, not SEQRES offsets.
  // Recognize canonical DNA/RNA and resolve explicitly annotated modifications.
  const bases=new Map('A C G U T I DA DC DG DT DI DU'.split(' ').map(name=>[name,name.at(-1)]));
  function pdbNucleotides(lines){
    const mods=new Map(),names=new Map(),seqres=new Map();
    for(const line of lines){
      if(line.startsWith('MODRES')){
        const residue=line.slice(12,15).trim(),chain=line[16]||' ';
        const sequence=residueNumber(line.slice(18,22).trim()),insertion=(line[22]||'').trim();
        const base=bases.get(line.slice(24,27).trim());
        if(!base||sequence===null)continue;
        mods.set(JSON.stringify([chain,sequence,insertion,residue]),base);
        let candidates=names.get(residue);
        if(!candidates)names.set(residue,candidates=new Set());
        candidates.add(base);
      }else if(line.startsWith('SEQRES')){
        const chain=line[11]||' ';
        let residues=seqres.get(chain);
        if(!residues)seqres.set(chain,residues=[]);
        // Entries start at column 20; neither the row number nor the total is a residue.
        residues.push(...line.slice(19,70).trim().split(/\s+/).filter(Boolean));
      }
    }
    const declared=[];
    for(const [chain,residues] of seqres){
      // DNA/RNA chains can contain uncommon or unresolved residue types.
      const entries=residues.map(residue=>{
        const aliases=names.get(residue);
        return {residue,base:bases.get(residue)||(aliases?.size===1?[...aliases][0]:'N')};
      });
      if(entries.some(entry=>entry.base!=='N')&&entries.length<=M.MAX_MACROMOLECULE_ATOMS)
        declared.push({chain,entries});
    }
    return {mods,declared};
  }

  function nucleotideGroups(atoms){
    const chains=new Map();
    for(const atom of atoms){
      const n=atom.nucleotide;
      if(!n||typeof n.chain!=='string'||!Number.isSafeInteger(n.sequence)||
        typeof n.insertion!=='string'||typeof n.residue!=='string'||!['A','C','G','U','T','I','N'].includes(n.base)||
        !(typeof n.segment==='string'||Number.isSafeInteger(n.segment)))continue;
      const key=JSON.stringify([n.chain,n.segment]);
      let chain=chains.get(key);
      if(!chain)chains.set(key,chain={chain:n.chain,segment:n.segment,residues:new Map()});
      const id=JSON.stringify([n.sequence,n.insertion]);
      let residue=chain.residues.get(id);
      if(!residue)chain.residues.set(id,residue={...n,atomIds:[],atoms:[]});
      residue.atomIds.push(atom.id);residue.atoms.push(atom);
    }
    return [...chains.values()].map(chain=>({...chain,residues:[...chain.residues.values()]}));
  }

  // Earliest and latest embeddings agree exactly when a coordinate residue has one
  // defensible SEQRES position. Never guess at gaps in repeated sequences.
  function attachSequencePositions(atoms,declared){
    const observed=new Map();
    for(const chain of nucleotideGroups(atoms)){
      let segments=observed.get(chain.chain);
      if(!segments)observed.set(chain.chain,segments=[]);
      segments.push(chain.residues);
    }
    return declared.map(({chain,entries})=>{
      const segments=observed.get(chain)??[];
      if(segments.length!==1)return {chain,entries,unmapped:Boolean(segments.length)};
      const residues=segments[0],early=[],late=[];
      // Compare original residue names, not just letters: distinct modifications
      // of one base must not become interchangeable during alignment.
      const embed=(direction,positions)=>{
        let offset=direction===1?0:entries.length-1;
        for(let i=direction===1?0:residues.length-1;i>=0&&i<residues.length;i+=direction){
          while(offset>=0&&offset<entries.length&&residues[i].residue!==entries[offset].residue)offset+=direction;
          if(offset<0||offset>=entries.length)return false;
          positions[i]=offset;offset+=direction;
        }
        return true;
      };
      if(!embed(1,early)||!embed(-1,late))return {chain,entries,unmapped:true};
      let unmapped=false;
      residues.forEach((residue,i)=>{
        if(early[i]!==late[i]){unmapped=true;return;}
        for(const atom of residue.atoms)atom.nucleotide.seqresIndex=early[i];
      });
      return {chain,entries,unmapped};
    });
  }

  function nucleotideSequences(state){
    const groups=nucleotideGroups(state.atoms),rows=[],attached=new Set();
    const declarations=state.metadata.pdbNucleotideSequences;
    if(Array.isArray(declarations)){
      const limit=M.MAX_MACROMOLECULE_ATOMS;
      let total=0;
      for(const item of declarations){
        if(!item||typeof item.chain!=='string'||!Array.isArray(item.entries)||
          (total+=item.entries.length)>limit)continue;
        const mapped=new Map(),duplicate=new Set();
        for(const group of groups){
          if(group.chain!==item.chain||typeof group.segment!=='number')continue;
          for(const residue of group.residues){
            const i=residue.seqresIndex;
            if(!Number.isSafeInteger(i)||i<0||i>=item.entries.length)continue;
            if(mapped.has(i))duplicate.add(i);
            mapped.set(i,residue);
          }
        }
        for(const i of duplicate)mapped.delete(i);
        const residues=item.entries.map((entry,i)=>{
          const residue=mapped.get(i);
          if(residue&&residue.residue===entry?.residue){
            attached.add(residue);return residue;
          }
          return {residue:String(entry?.residue??'').slice(0,3),base:['A','C','G','U','T','I'].includes(entry?.base)?entry.base:'N',atomIds:[]};
        });
        if(residues.length)rows.push({chain:item.chain,declared:true,unmapped:Boolean(item.unmapped)||duplicate.size>0,residues});
      }
    }
    for(const group of groups){
      if(group.residues.every(r=>attached.has(r)))continue;
      rows.push({...group,declared:false});
    }
    // This display model holds only IDs, never mutable atom objects.
    return rows.map(row=>({...row,residues:row.residues.map(({atoms,...residue})=>residue)}));
  }
  function pdb(text){
    const lines=text.split('\n'),cryst=lines.find(l=>l.startsWith('CRYST1'));
    const cell=cryst?cellParameters(cryst.slice(6,15),cryst.slice(15,24),cryst.slice(24,33),cryst.slice(33,40),cryst.slice(40,47),cryst.slice(47,54)):null;
    const ranges=pdbStructureRanges(lines),nucleotides=pdbNucleotides(lines),groups=[],connections=lines.filter(l=>l.startsWith('CONECT'));
    let rows=[],segment=0;
    for(const l of lines){
      if(l.startsWith('MODEL ')||l.startsWith('ENDMDL')){
        if(rows.length)groups.push(rows);
        rows=[];segment=0;
      }else if(l.startsWith('TER ')||l.trim()==='TER')segment++;
      else if(l.startsWith('ATOM  ')||l.startsWith('HETATM')){
        const nameField=l.slice(12,16),name=nameField.trim(),chain=l[21]||' ';
        const residueName=l.slice(17,20).trim(),sequence=residueNumber(l.slice(22,26).trim());
        const insertion=(l[26]||'').trim();
        const raw=l.slice(76,78).trim()||
          (nameField[0]===' '||/^\d/.test(nameField)?nameField.replace(/[\d\s]/g,'')[0]:name.match(/^[A-Za-z]{1,2}/)?.[0]);
        const charge=l.slice(78,80).trim(),kind=sequence===null?undefined:structureKind(ranges,chain,{sequence,insertion});
        const base=nucleotides.mods.get(JSON.stringify([chain,sequence,insertion,residueName]))||
          (l.startsWith('ATOM  ')?bases.get(residueName):undefined);
        rows.push({name,chain,segment,residueName,sequence,insertion,kind,raw,base,alt:(l[16]||'').trim(),
          protein:l.startsWith('ATOM  ')?aminoAcids.has(residueName)||Boolean(kind):modifiedAminoAcids.has(residueName),
          occupancy:Number(l.slice(54,60).trim()||1)||0,serial:l.slice(6,11).trim(),
          xyz:[l.slice(30,38),l.slice(38,46),l.slice(46,54)],
          charge:/^\d[+-]$/.test(charge)?Number(charge[0])*(charge[1]==='-'?-1:1):0});
      }
    }
    if(rows.length)groups.push(rows);
    const title=lines.find(l=>l.startsWith('TITLE '))?.slice(10).trim();
    return frames(groups.map((model,index)=>{
      const {atoms,ids,discardedAlternates}=molecularAtoms(model);
      const state=make(atoms,title||'PDB '+(index+1),'pdb',cell);
      const declarations=attachSequencePositions(state.atoms,nucleotides.declared);
      if(declarations.length)state.metadata.pdbNucleotideSequences=declarations;
      for(const line of connections){
        const serials=line.slice(6).match(/.{1,5}/g)?.map(x=>x.trim()).filter(Boolean)||[],from=ids.get(serials[0]);
        for(const target of serials.slice(1)){
          const to=ids.get(target);
          if(from&&to&&from!==to)M.addOrUpdateBond(state,from,to,1,'covalent','manual');
        }
      }
      state.metadata.importWarnings=discardedAlternates?['代替位置のある残基では、占有率に基づいて1組を表示します。']:[];
      return state;
    }));
  }
  function isMacromolecular(loop){
    return loop.headers.some(name=>name==='_atom_site_label_atom_id'||name==='_atom_site_auth_atom_id');
  }
  function categoryRows(block,prefix){
    const rows=block.loops.filter(loop=>loop.headers.some(h=>h.startsWith(prefix))).flatMap(loop=>loop.rows);
    if(Object.keys(block.tags).some(key=>key.startsWith(prefix)))rows.push(block.tags);
    return rows;
  }
  function mmcifStructureRanges(block){
    const label=new Map(),author=new Map();
    for(const prefix of ['_struct_conf_','_struct_sheet_range_']){
      for(const r of categoryRows(block,prefix)){
        const get=name=>cifValue(r[prefix+name]);
        const type=get('conf_type_id');
        let kind;
        if(prefix==='_struct_sheet_range_'||/^STRN/i.test(type))kind='sheet';
        else if(/^HELX/i.test(type))kind='helix';
        else continue;
        for(const [naming,ranges] of [['label',label],['auth',author]]){
          const chain=get('beg_'+naming+'_asym_id');
          if(!chain||chain!==get('end_'+naming+'_asym_id'))continue;
          const residue=side=>({sequence:residueNumber(get(side+'_'+naming+'_seq_id')),
            insertion:naming==='auth'?get('pdbx_'+side+'_pdb_ins_code'):''});
          addRange(ranges,chain,residue('beg'),residue('end'),kind);
        }
      }
    }
    return {label,author};
  }
  function macromolecularCif(block,loop){
    const ranges=mmcifStructureRanges(block),models=new Map();
    const peptides=new Set(categoryRows(block,'_entity_poly_').filter(row=>/polypeptide/i.test(row._entity_poly_type||''))
      .map(row=>cifValue(row._entity_poly_entity_id)));
    for(const r of loop.rows){
      const get=name=>cifValue(r['_atom_site_'+name]),model=get('pdbx_pdb_model_num')||'1';
      const labelChain=get('label_asym_id'),authorChain=get('auth_asym_id'),chain=labelChain||authorChain;
      const labelSequence=residueNumber(get('label_seq_id')),authorSequence=residueNumber(get('auth_seq_id'));
      const authorInsertion=get('pdbx_pdb_ins_code'),sequence=labelSequence??authorSequence;
      const insertion=labelSequence===null?authorInsertion:'';
      const residueName=get('label_comp_id')||get('auth_comp_id');
      const kind=(labelSequence!==null&&structureKind(ranges.label,labelChain,{sequence:labelSequence,insertion:''}))||
        (authorSequence!==null&&structureKind(ranges.author,authorChain,{sequence:authorSequence,insertion:authorInsertion}));
      const protein=peptides.has(get('label_entity_id'))||
        (sequence!==null&&aminoAcids.has(residueName)&&(labelSequence!==null||get('group_pdb')==='ATOM'));
      const name=get('label_atom_id')||get('auth_atom_id'),occupancy=Number(get('occupancy')||1)||0;
      if(!models.has(model))models.set(model,[]);
      const rows=models.get(model);
      rows.push({name,chain,sequence,insertion,segment:0,residueName,kind,protein,occupancy,alt:get('label_alt_id'),
        raw:get('type_symbol'),serial:get('id')||String(rows.length),xyz:['x','y','z'].map(k=>get('cartn_'+k)),
        charge:/^[+-]?\d+$/.test(get('pdbx_formal_charge'))?Number(get('pdbx_formal_charge')):0});
    }
    const lengths=['length_a','length_b','length_c','angle_alpha','angle_beta','angle_gamma'].map(k=>cifValue(block.tags['_cell_'+k]));
    const crystalCell=lengths.every(Boolean)?cellParameters(...lengths):null;
    return [...models.values()].map(rows=>{
      const {atoms,discardedAlternates}=molecularAtoms(rows);
      // Display deposited Cartesian coordinates without applying the crystal's
      // symmetry group or generating periodic contacts between proteins.
      const state=make(atoms,block.name||'mmCIF','mmcif');
      if(crystalCell)state.metadata.crystalCell=crystalCell;
      state.metadata.importWarnings=discardedAlternates?['代替位置のある残基では、占有率に基づいて1組を表示します。']:[];
      return state;
    });
  }
  function mol2(text){
    return frames(text.split(/@<TRIPOS>MOLECULE\s*\n/i).slice(1).map(block=>{
      const lines=block.split('\n'),title=lines[0],counts=lines[1]?.trim().split(/\s+/).map(number),sections={};let name=null;
      for(const l of lines.slice(2)){if(/^@<TRIPOS>/.test(l)){name=l.slice(9).trim();sections[name]=[];}else if(name&&l.trim()&&!l.startsWith('#'))sections[name].push(l);}
      const ids=new Map(),atoms=(sections.ATOM||[]).map(l=>{const p=l.trim().split(/\s+/),a=atom(p[5]?.split('.')[0],p.slice(2,5),p[8]!=null?{xyzExtras:{partial_charge:{type:'R',values:[String(number(p[8]))]}}}:{});if(ids.has(p[0]))throw Error('MOL2原子IDが重複しています。');ids.set(p[0],a.id);return a;});
      const s=make(atoms,title,'mol2');s.bonds=[];
      for(const l of sections.BOND||[]){const p=l.trim().split(/\s+/),order={ar:4,am:1,'1':1,'2':2,'3':3}[p[3]],a=ids.get(p[1]),b=ids.get(p[2]);if(!order||!a||!b||a===b)throw Error('MOL2の結合が未対応または不正です。');M.addOrUpdateBond(s,a,b,order,'covalent','manual');}
      if(atoms.length!==counts?.[0]||s.bonds.length!==counts?.[1])throw Error('MOL2の原子数・結合数が一致しません。');return s;
    }));
  }
  function quantum(text,format){
    let charge,multiplicity,body,title=format.toUpperCase(),scale=1;
    if(format==='orca'){
      const matches=[...text.matchAll(/^\s*\*\s*xyz\s+(-?\d+)\s+(\d+)\s*\n([\s\S]*?)^\s*\*\s*$/gmi)];if(matches.length!==1)throw Error('ORCAは単一の * xyz 電荷 多重度 … * 座標ブロックに対応します（xyzfile・内部座標は未対応）。');
      [,charge,multiplicity,body]=matches[0];if(/\b(?:bohrs|bohr|a\.u\.)\b/i.test(text))scale=.529177210903;
    }else{
      if(/--Link1--/i.test(text))throw Error('GaussianのLink1は分割して入力してください。');const lines=text.split('\n');let i=lines.findIndex(l=>/^\s*#/.test(l));if(i<0)throw Error('Gaussianのルート行がありません。');let route='';while(i<lines.length&&lines[i].trim())route+=lines[i++]+' ';while(i<lines.length&&!lines[i].trim())i++;let titles=[];while(i<lines.length&&lines[i].trim())titles.push(lines[i++]);title=titles.join(' ');while(i<lines.length&&!lines[i].trim())i++;const cm=lines[i++]?.trim().match(/^(-?\d+)\s+(\d+)$/);if(!cm)throw Error('Gaussianの電荷・多重度行を確認してください。');[,charge,multiplicity]=cm;const rows=[];while(i<lines.length&&lines[i].trim())rows.push(lines[i++]);body=rows.join('\n');if(/units\s*=\s*(?:\(\s*)?(?:au|bohr)/i.test(route))scale=.529177210903;
    }
    const atoms=body.split('\n').filter(l=>l.trim()).map(l=>{let p=l.trim().split(/[\s,]+/),symbol=/^\d+$/.test(p[0])?IO.ELEMENTS[Number(p[0])-1]:p[0];if(p.length===5&&/^-?[01]$/.test(p[1]))p.splice(1,1);if(p.length!==4)throw Error('Cartesian座標（元素 X Y Z）の入力に対応します。');return atom(symbol,p.slice(1).map(x=>number(x)*scale));});
    const s=make(atoms,title,format);s.metadata.totalCharge=Number(charge);s.metadata.multiplicity=Number(multiplicity);s.metadata.importWarnings=['座標・電荷・多重度を読み込みました。計算条件は実行・適用しません。'];return s;
  }
  function detect(text){
    if(text.trim().startsWith('{'))return 'json';const ct=IO.detectCTFile(text);if(ct)return ct;if(/@<TRIPOS>MOLECULE/.test(text))return 'mol2';if(/^\s*data_/im.test(text)&&/^\s*_atom_site[_.]/im.test(text))return 'cif';if(/^(ATOM  |HETATM|HEADER|CRYST1)/m.test(text))return 'pdb';if(/^\s*\*\s*xyz/im.test(text))return 'orca';if(/^\s*#/m.test(text)&&!text.trim().startsWith('#\\#CIF'))return 'gaussian';
    const l=text.trimStart().split('\n');if(/^\s*[+-]?(?:\d+\.?\d*|\.\d+)\s*$/.test(l[1]||'')&&!/^\d+\s*$/.test(l[0]))return 'poscar';return 'xyz';
  }
  function parse(text,format='auto'){
    text=newline(text);if(text.length>10*1024*1024)throw Error('構造データは10MB以下にしてください。');if(format==='auto'||!format)format=detect(text);
    const readers={xyz:IO.parseXYZToState,mol:IO.parseMolToState,sdf,cif,mmcif:cif,pdb,mol2,poscar:P.parsePOSCAR,json:IO.parseProject,gaussian:t=>quantum(t,'gaussian'),orca:t=>quantum(t,'orca')};if(!readers[format])throw Error('未対応の読み込み形式です: '+format);return readers[format](text);
  }
  IO.parseAuto=parse;MV.Formats={parse,detect,frames,cellParameters,nucleotideSequences};
})(window);
